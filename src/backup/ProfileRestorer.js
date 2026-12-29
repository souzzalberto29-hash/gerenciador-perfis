import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isLocked } from '../engine/nativeProcess.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { assertSpace, FILES_DIR, totalSize } from './copyProfiles.js';
import { cleanTemporary, createTemporary, layout } from './destination.js';
import { corrupted } from './errors.js';
import { restoreFiles } from './files.js';
import { KIND, readManifest, removeOwned, removeUnstarted, writeManifest } from './manifest.js';
import { hasUnreadableSecret, isActive, readFromBackup, readProfileRow, writeProfile } from './rows.js';
import { resolveInside } from './safePath.js';

export const UNDO_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const FOLDER = 'pasta';

const exists = (file) => fs.lstat(file).then(() => true, () => false);

/** No Windows o antivírus pode segurar uma pasta por um instante. */
async function rename(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fs.rename(from, to);
    } catch (error) {
      if (attempt === 10 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      await sleep(200);
    }
  }
}

/** Troca a pasta e os dados de um perfil pelos do backup, guardando o que havia para desfazer. */
export class ProfileRestorer {
  #db;
  #proxyStore;
  #profilesDir;
  #locks;
  #source;
  #undoDir;
  #workDir;
  #assertRoom;

  constructor({ db, proxyStore, profilesDir, dataDir, locks, source, assertRoom = () => {} }) {
    this.#assertRoom = assertRoom;
    this.#db = db;
    this.#proxyStore = proxyStore;
    this.#profilesDir = path.resolve(profilesDir);
    this.#locks = locks;
    this.#source = source;
    this.#undoDir = path.join(dataDir, 'antes-de-restaurar');
    this.#workDir = path.join(dataDir, 'restaurando');
  }

  createWorkFolder() {
    return createTemporary(this.#workDir, this.#source);
  }

  discardWorkFolder(dir) {
    return this.#clean(dir);
  }

  /** Confere tudo numa pasta à parte e só então troca. Devolve true se a senha do proxy precisa ser digitada de novo. */
  async restore({ root, entry, backupDb, signal }) {
    const release = this.#locks.startRestore(entry.id);
    let work;
    try {
      if (!isActive(readProfileRow(this.#db, entry.id))) this.#assertRoom(); // antes de copiar a pasta inteira
      const data = readFromBackup(backupDb, entry.id);
      const copyDir = resolveInside(layout(root).copies, entry.copy);
      const manifest = await readManifest(copyDir, KIND.copy, entry.copy_sha256);
      if (manifest.profile_id !== entry.id) throw corrupted('a cópia é de outro perfil');
      work = await this.createWorkFolder();
      await assertSpace(work, totalSize(manifest.files));
      const staged = path.join(work, FOLDER);
      await restoreFiles({ from: path.join(copyDir, FILES_DIR), to: staged, files: manifest.files, signal });
      const lost = await this.#swap(staged, data);
      logger.info('Perfil restaurado do backup', { id: entry.id });
      return lost;
    } finally {
      if (work) await this.#clean(work);
      release();
    }
  }

  /** Volta o perfil ao que era antes da restauração. O estado atual também é guardado. */
  async undo(id) {
    const entry = (await this.#undoEntries()).find((e) => e.id === id && e.manifest.row);
    if (!entry) throw new NotFoundError('Não há mais o que desfazer');
    const { profile_id: profileId, row } = entry.manifest;
    const release = this.#locks.startRestore(profileId);
    try {
      await this.#swap(path.join(entry.dir, FOLDER), { profile: row }, id);
      logger.info('Restauração desfeita', { id: profileId });
    } finally {
      release();
    }
  }

  async listUndo() {
    return (await this.#undoEntries()).filter((e) => e.manifest.row).map(({ id, manifest }) => ({
      id, profile_id: manifest.profile_id, name: manifest.row.name, created_at: manifest.created_at,
      expires_at: new Date(Date.parse(manifest.created_at) + UNDO_DAYS * DAY_MS).toISOString(),
    }));
  }

  /** Ao ligar: desfaz uma troca interrompida por queda e apaga o que venceu. */
  async recover() {
    await cleanTemporary(this.#workDir, this.#source);
    await removeUnstarted(this.#undoDir);
    for (const { id, dir, manifest } of await this.#undoEntries()) {
      if (manifest.swapping) {
        // Uma falha aqui não pode impedir o programa de ligar. A pasta guardada continua no lugar.
        await this.#rollBack(dir, manifest).then(
          () => logger.warn('Uma restauração foi interrompida: o perfil voltou ao que era', { id: manifest.profile_id }),
          (error) => logger.error(`Não consegui voltar o perfil ${manifest.profile_id}. O estado anterior está em ${dir}`, error),
        );
      } else if (Date.parse(manifest.created_at) + UNDO_DAYS * DAY_MS <= Date.now()) {
        await removeOwned(dir, KIND.undo, this.#source);
        logger.info('Estado anterior a uma restauração venceu e foi apagado', { id });
      }
    }
  }

  /** undoOf: o estado guardado que está voltando, se for um "desfazer". */
  async #swap(staged, { profile, proxy }, undoOf = null) {
    const current = readProfileRow(this.#db, profile.id);
    const folder = current?.userDataDir ?? profile.userDataDir;
    const target = resolveInside(this.#profilesDir, folder);
    if (path.dirname(target) !== this.#profilesDir) throw corrupted('pasta do perfil inválida');
    const owner = this.#db.prepare('SELECT 1 FROM profiles WHERE userDataDir = ? AND id <> ?').get(folder, profile.id);
    if (owner) throw corrupted('a pasta pertence a outro perfil');
    if (await isLocked(target)) throw new ConflictError('Feche o perfil antes de restaurar', 'PROFILE_OPEN');

    const undo = path.join(this.#undoDir, randomUUID());
    const hadFolder = await exists(target);
    const manifest = {
      source: this.#source, created_at: new Date().toISOString(), profile_id: profile.id, folder, row: current ?? null,
      swapping: true, had_folder: hadFolder, undo_of: undoOf,
    };
    await fs.mkdir(undo, { recursive: true });
    await writeManifest(undo, KIND.undo, manifest);
    let createdProxy;
    try {
      if (hadFolder) await rename(target, path.join(undo, FOLDER));
      else await fs.mkdir(path.join(undo, FOLDER)); // sem pasta antes: desfazer devolve uma vazia
      await fs.mkdir(this.#profilesDir, { recursive: true }); // instalação nova: ainda não existe
      await rename(staged, target);
      createdProxy = writeProfile(this.#db, { profile, proxy }, this.#assertRoom);
      await writeManifest(undo, KIND.undo, { ...manifest, swapping: false });
    } catch (error) {
      if (await exists(target) && !await exists(staged)) await rename(target, staged); // o undo ainda precisa dela
      await this.#rollBack(undo, manifest);
      throw error;
    }
    await this.#keepOnly(profile.id, undo);
    return createdProxy ? hasUnreadableSecret(this.#proxyStore, createdProxy) : false;
  }

  /** Pode ser chamado com a troca parada em qualquer ponto. */
  async #rollBack(dir, { profile_id: profileId, folder, row, had_folder: hadFolder, undo_of: undoOf }) {
    const saved = path.join(dir, FOLDER);
    const target = resolveInside(this.#profilesDir, folder);
    const oldMoved = hadFolder && await exists(saved);
    if ((oldMoved || !hadFolder) && await exists(target)) {
      // Num "desfazer", a pasta que entrou é a única cópia daquele estado: volta para onde estava.
      const home = undoOf && resolveInside(this.#undoDir, `${undoOf}/${FOLDER}`);
      const keep = home && await exists(path.dirname(home)) && !await exists(home);
      await rename(target, keep ? home : path.join(dir, 'descartada'));
    }
    if (oldMoved) await rename(saved, target);
    if (row) {
      writeProfile(this.#db, { profile: row });
      if (row.deleted_at) this.#db.prepare('UPDATE profiles SET deleted_at = ? WHERE id = ?').run(row.deleted_at, profileId);
    } else {
      this.#db.prepare('DELETE FROM profiles WHERE id = ?').run(profileId); // não existia antes
    }
    await removeOwned(dir, KIND.undo, this.#source);
  }

  /** Só dá para desfazer a última restauração de cada perfil. */
  async #keepOnly(profileId, keep) {
    for (const { dir, manifest } of await this.#undoEntries()) {
      if (manifest.profile_id === profileId && dir !== keep) await this.#clean(dir, KIND.undo);
    }
  }

  async #undoEntries() {
    const found = [];
    for (const id of await fs.readdir(this.#undoDir).catch(() => [])) {
      const dir = path.join(this.#undoDir, id);
      const manifest = await readManifest(dir, KIND.undo).catch(() => null);
      if (manifest?.source === this.#source) found.push({ id, dir, manifest });
    }
    return found.sort((a, b) => (a.manifest.created_at < b.manifest.created_at ? 1 : -1));
  }

  /** O perfil já voltou: uma sobra que não saiu agora não pode virar erro. */
  async #clean(dir, kind = KIND.temporary) {
    await removeOwned(dir, kind, this.#source).catch((error) => logger.error(`Sobra não apagada: ${dir}`, error));
  }
}
