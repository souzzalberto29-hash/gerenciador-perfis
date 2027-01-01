import fs from 'node:fs/promises';
import path from 'node:path';
import { ACCOUNT_FILES } from '../account/files.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { assertSpace, ProfileCopier, stampOf } from './copyProfiles.js';
import {
  assertDestination, cleanTemporary, createTemporary, describeDestination, findBackup, layout, listBackups,
  prepareDestination, removeUnusedCopies, rotate,
} from './destination.js';
import { BackupError, Interrupted, noDestination, noSpace } from './errors.js';
import { checkFiles, copyChecked, hashFile, restoreFiles } from './files.js';
import { KIND, MANIFEST, writeManifest } from './manifest.js';
import { ProfileRestorer } from './ProfileRestorer.js';
import { addMissingProxies, hasUnreadableSecret, openBackupDatabase, readProfileRow, snapshotDatabase } from './rows.js';
import { resolveInside } from './safePath.js';
import { APPEARANCE_FILE } from '../core/Appearance.js';
import { APP_SETTINGS_FILE } from '../core/AppSettings.js';
import { BackupSettings, SETTINGS_FILE } from './settings.js';

const DB_NAME = 'profiles.db';
const KEYS_DIR = 'chaves';
const NOT_KEYS = [...Object.values(ACCOUNT_FILES), APP_SETTINGS_FILE, APPEARANCE_FILE];
const MAX_KEY_BYTES = 1024 * 1024;
const MINUTE = 60 * 1000;
const FIRST_CHECK_MS = 2 * MINUTE;
const CHECK_EVERY_MS = 10 * MINUTE;
/** Menos que 24 h: quem liga o PC todo dia na mesma hora não pode pular um dia por minutos. */
const DAILY_MS = 20 * 60 * MINUTE;
const RETRY_MS = 60 * MINUTE;

const NOT_COPIED = { open: 'estava aberto', failed: 'não deu para copiar' };

/** Backup dos perfis: quando roda, o que guarda, o que apaga e o que devolve. Uma tarefa por vez. */
export class BackupService {
  #db;
  #dbPath;
  #dataDir;
  #profilesDir;
  #proxyStore;
  #locks;
  #settings;
  #restorer;
  #defaultDestination;
  #pickFolder;
  #company;
  /** { kind, done, total, controller, finished } */
  #job = null;
  #lastRestore = null;
  #timers = [];
  #stopped = false;

  /**
   * @param {{ id: string, owner: boolean }} [options.company] conta em uso. owner = a que ficou com os perfis que já
   *   existiam neste PC, e por isso também com os backups feitos antes de haver contas.
   * @param {() => void} [options.assertRoom] lança se o plano não aceita mais um perfil
   */
  constructor({ db, dbPath, profilesDir, proxyStore, locks, defaultDestination = null, pickFolder = null, company = null, assertRoom }) {
    this.#company = company;
    this.#db = db;
    this.#dbPath = path.resolve(dbPath);
    this.#dataDir = path.dirname(this.#dbPath);
    this.#profilesDir = path.resolve(profilesDir);
    this.#proxyStore = proxyStore;
    this.#locks = locks;
    this.#defaultDestination = defaultDestination;
    this.#pickFolder = pickFolder;
    this.#settings = new BackupSettings(this.#dataDir);
    this.#restorer = new ProfileRestorer({
      db, proxyStore, profilesDir, dataDir: this.#dataDir, locks, source: this.#settings.get().source, assertRoom,
    });
  }

  /** Chame antes de deixar abrir perfis. */
  recover() {
    return this.#restorer.recover();
  }

  assertNotRestoring(id) {
    this.#locks.assertNotRestoring(id);
  }

  startSchedule() {
    const check = () => {
      if (!this.#isDue()) return;
      this.start().catch((error) => logger.error('O backup automático não começou', error));
    };
    this.#timers = [setTimeout(check, FIRST_CHECK_MS), setInterval(check, CHECK_EVERY_MS)];
  }

  async stop() {
    this.#stopped = true;
    this.#timers.forEach(clearTimeout);
    this.#job?.controller.abort();
    await this.#job?.finished;
  }

  /** Espera a tarefa em andamento terminar. */
  async idle() {
    await this.#job?.finished;
  }

  async status() {
    const { source, destination, ...settings } = this.#settings.get();
    const root = destination ?? this.#defaultDestination;
    const place = { path: root, chosen: destination !== null, available: false };
    if (destination) {
      try {
        await assertDestination(destination);
        Object.assign(place, await describeDestination(destination, this.#dataDir), { available: true });
      } catch (error) {
        place.error = (error instanceof BackupError ? error : noDestination()).message;
      }
    }
    const { kind, done, total } = this.#job ?? {};
    return {
      ...settings, destination: place, job: kind ? { kind, done, total } : null, last_restore: this.#lastRestore,
      undo: await this.#restorer.listUndo(), can_pick_folder: this.#pickFolder !== null,
    };
  }

  async configure(data) {
    const { destination, keep, automatic } = data ?? {};
    const changes = {};
    if (keep !== undefined) changes.keep = keep;
    if (automatic !== undefined) changes.automatic = automatic;
    if (destination !== undefined) {
      this.#assertFree(); // a mesma pasta de novo também vale: é como recriar uma que foi apagada
      changes.destination = await this.#prepare(destination);
      changes.last_error = null;
    }
    this.#settings.set(changes);
    return this.status();
  }

  async pickFolder() {
    if (!this.#pickFolder) throw new NotFoundError('Escolher a pasta numa janela só funciona no aplicativo');
    return this.#pickFolder();
  }

  async list() {
    const { source } = this.#settings.get();
    const backups = (await listBackups(await this.#destination())).filter(({ manifest }) => !manifest || this.#isOurs(manifest));
    return backups.map(({ id, manifest }) => (manifest ? {
      id, damaged: false, own: manifest.source === source, created_at: manifest.created_at,
      bytes: manifest.bytes, written_bytes: manifest.written_bytes, profiles: manifest.profiles.length,
      left_out: manifest.profiles.filter((p) => p.status !== 'ok')
        .map((p) => ({ id: p.id, name: p.name, reason: NOT_COPIED[p.status], copied_at: p.copied_at })),
    } : { id, damaged: true }));
  }

  async get(id) {
    const { manifest } = await this.#find(await this.#destination(), id);
    return {
      id, created_at: manifest.created_at,
      profiles: manifest.profiles.map(({ id: profileId, name, number, bytes, copied_at }) => {
        const row = readProfileRow(this.#db, profileId);
        const now = !row ? 'missing' : row.deleted_at ? 'trash' : 'active';
        return { id: profileId, name, number, bytes, copied_at, now };
      }),
    };
  }

  /** Duas contas podem usar a mesma pasta: uma não vê nem restaura os perfis da outra. */
  #isOurs({ company }) {
    if (!this.#company) return true; // sem login
    return company ? company === this.#company.id : this.#company.owner;
  }

  async #find(root, id) {
    const backup = await findBackup(root, id);
    if (!this.#isOurs(backup.manifest)) throw new NotFoundError('Backup não encontrado');
    return backup;
  }

  /** Começa um backup e volta logo. Só lança o que impede de começar. */
  start() {
    return this.#run('backup', async (job) => {
      this.#settings.set({ last_attempt_at: new Date().toISOString() });
      try {
        const root = await this.#destination();
        return () => this.#backup(root, job);
      } catch (error) {
        this.#settings.set({ last_error: error.message });
        throw error;
      }
    }, (error) => {
      if (error instanceof Interrupted) return; // o programa está fechando: na próxima vez continua
      if (!(error instanceof BackupError)) logger.error('O backup falhou', error);
      else logger.warn('O backup falhou', { code: error.code });
      const message = error instanceof BackupError ? error.message
        : 'O backup não terminou por um erro inesperado. Os anteriores continuam inteiros. O motivo está no log.';
      this.#settings.set({ last_error: message });
    });
  }

  startRestore(backupId, { profileId, overwrite }) {
    return this.#run('restore', async (job) => {
      const root = await this.#destination();
      const { dir, manifest } = await this.#find(root, backupId);
      let entries = manifest.profiles;
      if (profileId !== undefined) {
        entries = entries.filter((p) => p.id === profileId);
        if (!entries.length) throw new NotFoundError('Este perfil não está neste backup');
        if (!entries[0].copy) throw new ConflictError('Este backup não tem uma cópia deste perfil', 'BACKUP_WITHOUT_COPY');
        if (!overwrite && readProfileRow(this.#db, profileId)) {
          throw new ConflictError('Este perfil ainda existe. Confirme para trocar pelo do backup.', 'PROFILE_EXISTS');
        }
        this.#locks.startRestore(profileId)(); // aberto: avisa agora, e não no fim
      }
      job.total = entries.length;
      this.#lastRestore = null;
      return () => this.#restore({ root, dir, manifest, entries, overwrite, all: profileId === undefined }, job);
    }, (error) => {
      if (error instanceof Interrupted) return;
      if (!(error instanceof BackupError)) logger.error('A restauração falhou', error);
      const message = error instanceof BackupError ? error.message : 'A restauração falhou por um erro inesperado. O motivo está no log.';
      this.#lastRestore = { error: message, restored: [], skipped: [], needs_password: [] };
    });
  }

  async undo(id) {
    let failure = null;
    await this.#run('undo', async () => () => this.#restorer.undo(id), (error) => { failure = error; });
    await this.idle();
    if (failure) throw failure;
    this.#lastRestore = null;
  }

  // --- uma tarefa por vez ---

  #assertFree() {
    if (this.#stopped) throw new ConflictError('O programa está encerrando', 'SHUTTING_DOWN');
    if (this.#job) throw new ConflictError('Já há um backup ou uma restauração em andamento. Espere terminar.', 'BACKUP_BUSY');
  }

  /** prepare() confere e devolve o trabalho, que segue sozinho. Erro em prepare() vai para quem pediu. */
  async #run(kind, prepare, onError) {
    this.#assertFree();
    const { promise: finished, resolve } = Promise.withResolvers();
    const job = { kind, done: 0, total: 0, controller: new AbortController(), finished };
    this.#job = job;
    const end = () => {
      this.#job = null;
      resolve();
    };
    let work;
    try {
      work = await prepare(job);
    } catch (error) {
      end();
      throw error;
    }
    work().catch(onError).catch((error) => logger.error('Falha ao registrar o resultado', error)).finally(end);
  }

  #isDue() {
    const { automatic, last_success_at: success, last_attempt_at: attempt } = this.#settings.get();
    const since = (at) => (at ? Math.abs(Date.now() - Date.parse(at)) : Infinity); // relógio atrasado não trava
    return automatic && !this.#job && !this.#stopped && since(success) >= DAILY_MS && since(attempt) >= RETRY_MS;
  }

  // --- destino ---

  #prepare(chosen) {
    return prepareDestination(chosen, { dataDir: this.#dataDir, source: this.#settings.get().source });
  }

  /** Pasta pronta para usar. Na primeira vez, sem nenhuma escolhida, cria a padrão. */
  async #destination() {
    const { destination } = this.#settings.get();
    if (destination) {
      await assertDestination(destination);
      return destination;
    }
    if (!this.#defaultDestination) throw new BackupError('Escolha a pasta do backup', 'BACKUP_DESTINATION_MISSING');
    const created = await this.#prepare(this.#defaultDestination);
    this.#settings.set({ destination: created });
    return created;
  }

  // --- backup ---

  async #backup(root, job) {
    const started = Date.now();
    const { signal } = job.controller;
    const { source, keep } = this.#settings.get();
    const { backups, temporary } = layout(root);
    await cleanTemporary(temporary, source);
    try {
      await assertSpace(root, (await fs.stat(this.#dbPath)).size);
      const work = await createTemporary(temporary, source);
      const rows = await snapshotDatabase(this.#db, path.join(work, DB_NAME));
      const files = [await this.#describe(work, DB_NAME), ...await this.#copyKeys(work, signal)];
      job.total = rows.length;

      const previous = (await listBackups(root)).find((b) => b.manifest?.source === source)?.manifest;
      const copier = await ProfileCopier.create({ root, profilesDir: this.#profilesDir, source, locks: this.#locks, signal, previous });
      const profiles = [];
      for (const row of rows) {
        if (signal.aborted) throw new Interrupted();
        const entry = await copier.copy(row);
        // Apagado de vez depois que o banco foi copiado: não há mais o que guardar.
        if (entry.status !== 'failed' || readProfileRow(this.#db, row.id)) profiles.push(entry);
        job.done += 1;
      }

      const created = new Date();
      await writeManifest(work, KIND.backup, {
        source, company: this.#company?.id, created_at: created.toISOString(), files, profiles,
        bytes: files.concat(profiles).reduce((sum, item) => sum + (item.size ?? item.bytes), 0),
        written_bytes: copier.written + files.reduce((sum, file) => sum + file.size, 0),
      });
      await checkFiles(work, files, { full: true, signal });
      const id = stampOf(created);
      await fs.rename(work, path.join(backups, id));
      this.#settings.set({ last_success_at: created.toISOString(), last_error: null });
      logger.info('Backup feito', {
        id, profiles: profiles.length, leftOut: profiles.filter((p) => p.status !== 'ok').length, ms: Date.now() - started,
      });
      // O novo já vale. Se a limpeza falhar, sobra coisa a mais, nunca a menos.
      await rotate(root, { source, keep, newest: id }).catch((error) => logger.error('Falha ao apagar backups antigos', error));
    } catch (error) {
      if (['ENOSPC', 'SQLITE_FULL', 'BACKUP_NO_SPACE'].includes(error.code)) {
        await cleanTemporary(temporary, source).then(() => removeUnusedCopies(root, source))
          .catch((failure) => logger.error('Falha ao liberar espaço', failure));
        throw error instanceof BackupError ? error : noSpace(error);
      }
      if (error instanceof Interrupted) throw error;
      await assertDestination(root);
      throw error;
    } finally {
      await cleanTemporary(temporary, source).catch((error) => logger.error('Falha ao limpar a pasta temporária', error));
    }
  }

  async #describe(work, name) {
    const { size, mtimeMs } = await fs.stat(path.join(work, name));
    return { path: name, size, mtime: Math.floor(mtimeMs), sha256: (await hashFile(path.join(work, name))).sha256 };
  }

  /**
   * Arquivos soltos da pasta de dados que não são do banco, do log nem daqui: é onde fica a chave
   * que protege as senhas dos proxies. A sessão da conta fica de fora. São copiados sem interpretar o conteúdo.
   */
  async #copyKeys(work, signal, folder = `${KEYS_DIR}/`) {
    const copied = [];
    for (const entry of await fs.readdir(this.#dataDir, { withFileTypes: true })) {
      if (!entry.isFile() || !this.#isKeyFile(entry.name)) continue;
      const from = path.join(this.#dataDir, entry.name);
      const { size, mtimeMs } = await fs.stat(from);
      if (size > MAX_KEY_BYTES) continue;
      const file = `${folder}${entry.name}`;
      await fs.mkdir(path.dirname(resolveInside(work, file)), { recursive: true });
      copied.push({ path: file, mtime: Math.floor(mtimeMs), ...await copyChecked(from, resolveInside(work, file), signal) });
    }
    return copied;
  }

  #isKeyFile(name) {
    const lower = name.toLowerCase();
    return !lower.startsWith(path.basename(this.#dbPath).toLowerCase()) && !lower.startsWith(SETTINGS_FILE)
      && !NOT_KEYS.includes(lower) && !/\.(log|tmp|novo)$/.test(lower);
  }

  // --- restauração ---

  async #restore({ root, dir, manifest, entries, overwrite, all }, job) {
    const { signal } = job.controller;
    const result = { restored: [], skipped: [], needs_password: [] };
    await checkFiles(dir, manifest.files, { full: true, signal });
    const work = await this.#restorer.createWorkFolder();
    let backupDb;
    try {
      await this.#restoreKeys(dir, manifest.files, signal);
      // Atualizar um banco antigo pode ter de trancar senhas: precisa ser com a chave daqui.
      await this.#copyKeys(work, signal, '');
      backupDb = await openBackupDatabase(path.join(dir, DB_NAME), work);
      await this.#adoptKeys(work);
      for (const entry of entries) {
        if (signal.aborted) throw new Interrupted();
        const { id, name } = entry;
        const skip = (reason) => result.skipped.push({ id, name, reason });
        if (!entry.copy) skip('sem cópia neste backup');
        else if (!overwrite && readProfileRow(this.#db, id)) skip('ainda existe');
        else {
          try {
            if (await this.#restorer.restore({ root, entry, backupDb, signal })) result.needs_password.push(name);
            result.restored.push({ id, name });
          } catch (error) {
            if (error instanceof Interrupted) throw error;
            if (!error.status) logger.error(`Falha ao restaurar o perfil ${id}`, error);
            skip(['ENOSPC', 'BACKUP_NO_SPACE'].includes(error.code) ? 'falta espaço neste PC' : error.status ? error.message : 'erro inesperado, veja o log');
          }
        }
        job.done += 1;
      }
      if (all) {
        for (const id of addMissingProxies(this.#db, backupDb)) {
          if (hasUnreadableSecret(this.#proxyStore, id)) result.needs_password.push(this.#proxyStore.get(id).address);
        }
      }
      this.#lastRestore = result;
    } finally {
      backupDb?.close();
      await this.#restorer.discardWorkFolder(work);
    }
  }

  /** Se atualizar o banco antigo criou uma chave, as senhas dele dependem dela: vem para cá, se faltar. */
  async #adoptKeys(work) {
    for (const name of await fs.readdir(work)) {
      if (name === MANIFEST || !this.#isKeyFile(name)) continue;
      const from = path.join(work, name);
      if (!(await fs.lstat(from)).isFile()) continue;
      await fs.copyFile(from, path.join(this.#dataDir, name), fs.constants.COPYFILE_EXCL).catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
  }

  /** Uma chave que já existe aqui nunca é trocada: as senhas atuais dependem dela. */
  async #restoreKeys(dir, files, signal) {
    for (const file of files) {
      const [folder, name] = file.path.split('/');
      if (folder !== KEYS_DIR || !name || !this.#isKeyFile(name)) continue;
      const missing = await fs.lstat(path.join(this.#dataDir, name)).then(() => false, (error) => error.code === 'ENOENT');
      if (!missing) continue;
      await restoreFiles({ from: path.join(dir, KEYS_DIR), to: this.#dataDir, files: [{ ...file, path: name }], signal });
    }
  }
}
