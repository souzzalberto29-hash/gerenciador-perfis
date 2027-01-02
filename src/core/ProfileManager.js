import fs from 'node:fs/promises';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { parseSnapshot } from '../engine/hardwareIdentity.js';
import { randomSeed, seedFromExport } from '../engine/seed.js';
import { isSlot, leastUsedSlot } from '../engine/slots.js';
import { ProxyStore } from '../proxy/ProxyStore.js';
import { maskProxy, parseProxy } from '../utils/proxy.js';
import { normalizeTags } from '../utils/tags.js';
import { DEFAULT_ENGINE, normalizeEngine } from '../engine/names.js';
import { buildFingerprint, withoutRemovedFields } from './fingerprint.js';
import { planLabelChange } from './labels.js';

function normalizeName(name) {
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('name é obrigatório');
  return name.trim();
}

function normalizeProxy(proxy) {
  return parseProxy(proxy) ? proxy.trim() : null;
}

function normalizeGroup(group) {
  if (typeof group !== 'string') throw new ValidationError('group_name deve ser texto');
  return group.trim();
}

function normalizeNotes(notes) {
  if (typeof notes !== 'string') throw new ValidationError('notes deve ser texto');
  return notes;
}

/** O aviso vai dentro do arquivo: quem o abrir depois também precisa saber. */
function withExportWarnings(profile) {
  const warnings = [];
  if (profile.proxy_unreadable) {
    warnings.push('A senha do proxy não pôde ser lida e não está neste arquivo. Antes de importar, corrija o campo proxy.');
  } else if (parseProxy(profile.proxy)?.password) {
    warnings.push('Este arquivo tem a senha do proxy em texto puro. Guarde em lugar seguro e apague depois de usar.');
  }
  return { ...profile, warnings };
}

/** Aceita o JSON como texto ou já convertido em objeto. */
function readImportData(jsonData) {
  let data = jsonData;
  if (typeof jsonData === 'string') {
    try {
      data = JSON.parse(jsonData);
    } catch {
      throw new ValidationError('importação: o texto não é um JSON válido');
    }
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new ValidationError('importação: envie o JSON de um único perfil');
  }
  return data;
}

/** Quanto tempo um perfil apagado espera na lixeira antes de sumir de vez. */
export const TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** O IP e o país vêm do último teste do proxy do perfil. */
const SELECT = `
  SELECT profiles.*, proxies.last_ip, proxies.last_country
  FROM profiles LEFT JOIN proxies ON proxies.id = profiles.proxy_id
`;

/** Cria, lê, altera e apaga perfis: a linha no banco e a pasta isolada de cada um. */
export class ProfileManager {
  #db;
  #profilesDir;
  #proxies;
  #statements;
  #defaultEngine;
  #maxProfiles;

  constructor({ db, profilesDir, proxyStore = new ProxyStore(db), defaultEngine = DEFAULT_ENGINE, maxProfiles = () => Infinity }) {
    this.#maxProfiles = maxProfiles;
    this.#defaultEngine = defaultEngine;
    this.#db = db;
    this.#profilesDir = path.resolve(profilesDir);
    this.#proxies = proxyStore;
    this.#statements = {
      insert: db.prepare(`
        INSERT INTO profiles
          (id, number, name, proxy_id, userDataDir, fingerprint_config, tags, group_name, notes, engine, seed, hardware_identity, identity_slot, created_at, updated_at)
        VALUES
          (@id, (SELECT COALESCE(MAX(number), 0) + 1 FROM profiles), @name, @proxy_id, @userDataDir,
           @fingerprint_config, @tags, @group_name, @notes, @engine, @seed, @hardware_identity, @identity_slot, @created_at, @updated_at)
      `),
      all: db.prepare(`${SELECT} WHERE deleted_at IS NULL ORDER BY profiles.created_at DESC, profiles.rowid DESC`),
      count: db.prepare('SELECT COUNT(*) FROM profiles WHERE deleted_at IS NULL').pluck(),
      byId: db.prepare(`${SELECT} WHERE profiles.id = ? AND deleted_at IS NULL`),
      identities: db.prepare('SELECT identity_slot, hardware_identity FROM profiles'), // conta também a lixeira
      seedInUse: db.prepare('SELECT 1 FROM profiles WHERE seed = ?').pluck(), // conta também a lixeira
      update: db.prepare(`
        UPDATE profiles
        SET name = @name, proxy_id = @proxy_id, fingerprint_config = @fingerprint_config,
            tags = @tags, group_name = @group_name, notes = @notes, engine = @engine, updated_at = @updated_at
        WHERE id = @id
      `),
      labels: db.prepare('UPDATE profiles SET group_name = @group_name, tags = @tags, updated_at = @updated_at WHERE id = @id'),
      opened: db.prepare('UPDATE profiles SET last_opened_at = ?, engine_version = COALESCE(?, engine_version) WHERE id = ?'),
      identity: db.prepare('UPDATE profiles SET hardware_identity = ? WHERE id = ?'),
      trash: db.prepare(`${SELECT} WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, profiles.rowid DESC`),
      trashedById: db.prepare(`${SELECT} WHERE profiles.id = ? AND deleted_at IS NOT NULL`),
      setDeletedAt: db.prepare('UPDATE profiles SET deleted_at = ? WHERE id = ?'),
      delete: db.prepare('DELETE FROM profiles WHERE id = ?'),
    };
  }

  /**
   * @param {string} name
   * @param {string|null} proxy "ip:porta" ou "ip:porta:usuario:senha"
   * @param {{ proxy_id?: string, fingerprint_config?: object, tags?: string[], group_name?: string, notes?: string,
   *   engine?: string, seed?: number, hardware_identity?: object, identity_slot?: number|null }} options
   *   proxy_id usa um proxy já cadastrado, no lugar do texto
   *   seed é a identidade desejada; se outro perfil já a usa, ou se faltar, sorteia uma livre
   *   hardware_identity e identity_slot só valem junto com a semente deles: numa semente sorteada, são descartados
   */
  async createProfile(name, proxy = null, options = {}) {
    const {
      proxy_id, fingerprint_config = {}, tags = [], group_name = '', notes = '', engine = this.#defaultEngine, seed, hardware_identity = null, identity_slot = null,
    } = options;
    if (identity_slot !== null && !isSlot(identity_slot)) throw new ValidationError('identity_slot inválida: use a que veio na exportação do perfil');
    const snapshot = hardware_identity === null ? null : JSON.stringify(parseSnapshot(hardware_identity));
    const id = uuidv4();
    const now = new Date().toISOString();
    const row = {
      id,
      name: normalizeName(name),
      userDataDir: id,
      fingerprint_config: JSON.stringify(buildFingerprint(fingerprint_config)),
      tags: JSON.stringify(normalizeTags(tags)),
      group_name: normalizeGroup(group_name),
      notes: normalizeNotes(notes),
      engine: normalizeEngine(engine),
      created_at: now,
      updated_at: now,
    };

    const findProxyId = this.#proxyChoice({ proxy, proxy_id });

    const folder = this.#resolveFolder(row.userDataDir);
    await fs.mkdir(folder, { recursive: true });
    try {
      // A semente é escolhida junto com a gravação: duas importações ao mesmo tempo não a repetem.
      this.#db.transaction(() => {
        this.assertRoom();
        const chosen = this.#freeSeed(seed);
        const proxyId = findProxyId();
        this.#proxies.assertFreeFor(proxyId);
        const kept = chosen === seed;
        this.#statements.insert.run({
          ...row, seed: chosen, hardware_identity: kept ? snapshot : null, identity_slot: kept ? identity_slot : this.#freeSlot(), proxy_id: proxyId,
        });
      })();
    } catch (error) {
      await fs.rm(folder, { recursive: true, force: true }); // não deixa pasta órfã
      throw error;
    }
    logger.info('Perfil criado', { id, name: row.name });
    return this.getProfileById(id);
  }

  getAllProfiles() {
    return this.#statements.all.all().map((row) => this.#toProfile(row));
  }

  countProfiles() {
    return this.#statements.count.get();
  }

  /** Lança NotFoundError se o perfil não existir. */
  getProfileById(id) {
    const row = this.#statements.byId.get(id);
    if (!row) throw new NotFoundError(`Perfil não encontrado: ${id}`);
    return this.#toProfile(row);
  }

  /**
   * Altera só os campos enviados: name, proxy ou proxy_id, fingerprint_config, tags, group_name, notes, engine.
   * Em fingerprint_config, o que não for enviado mantém o valor atual.
   */
  updateProfile(id, data) {
    const current = this.getProfileById(id);
    const { name, proxy, proxy_id, fingerprint_config, tags, group_name, notes, engine, seed } = data ?? {};
    // Igual à atual pode: é quem leu o perfil e devolveu tudo.
    if (seed !== undefined && seed !== current.seed) {
      throw new ValidationError('seed não pode ser alterada: ela é a identidade do perfil, e trocá-la faria os sites verem outra pessoa');
    }
    if ([name, proxy, proxy_id, fingerprint_config, tags, group_name, notes, engine].every((value) => value === undefined)) {
      throw new ValidationError('Envie ao menos um campo: name, proxy, proxy_id, fingerprint_config, tags, group_name, notes ou engine');
    }

    const findProxyId = this.#proxyChoice({ proxy, proxy_id }, current);
    const row = {
      id,
      name: name === undefined ? current.name : normalizeName(name),
      fingerprint_config: JSON.stringify(buildFingerprint(fingerprint_config, current.fingerprint_config)),
      tags: JSON.stringify(tags === undefined ? current.tags : normalizeTags(tags)),
      group_name: group_name === undefined ? current.group_name : normalizeGroup(group_name),
      notes: notes === undefined ? current.notes : normalizeNotes(notes),
      engine: engine === undefined ? current.engine : normalizeEngine(engine),
      updated_at: new Date().toISOString(),
    };
    this.#db.transaction(() => {
      const proxyId = findProxyId();
      if (proxyId !== current.proxy_id) this.#proxies.assertFreeFor(proxyId, id);
      this.#statements.update.run({ ...row, proxy_id: proxyId });
    })();
    logger.info('Perfil alterado', { id });
    return this.getProfileById(id);
  }

  /**
   * Cria, renomeia ou apaga um grupo ou uma tag em todos os perfis de uma vez (veja src/core/labels.js).
   * `assertFree(id)` lança se um dos perfis não puder mudar agora: aí nenhum muda.
   */
  changeLabel(change, assertFree = () => {}) {
    const planned = this.#db.transaction(() => {
      const rows = planLabelChange(this.getAllProfiles(), this.getTrash(), change ?? {});
      const now = new Date().toISOString();
      for (const row of rows) {
        assertFree(row.id);
        this.#statements.labels.run({ ...row, tags: JSON.stringify(row.tags), updated_at: now });
      }
      return rows;
    })();
    logger.info('Grupo ou tag alterado', { kind: change.kind, profiles: planned.length });
    return { changed: planned.length };
  }

  recordOpened(id, engineVersion = null) {
    this.#statements.opened.run(new Date().toISOString(), engineVersion, id);
  }

  /** Guarda a identidade de hardware do perfil (veja src/engine/hardwareIdentity.js). */
  saveIdentity(id, snapshot) {
    this.#statements.identity.run(JSON.stringify(parseSnapshot(snapshot)), id);
  }

  /**
   * Manda para a lixeira. Logins, grupo e proxy ficam guardados.
   * O navegador do perfil precisa estar fechado: quem chama garante isso.
   */
  trashProfile(id) {
    this.getProfileById(id);
    this.#statements.setDeletedAt.run(new Date().toISOString(), id);
    logger.info('Perfil mandado para a lixeira', { id });
    return { id, trashed: true };
  }

  /** Perfis na lixeira, com a data em que somem de vez. */
  getTrash() {
    return this.#statements.trash.all().map((row) => ({
      ...this.#toProfile(row),
      expires_at: new Date(Date.parse(row.deleted_at) + TRASH_DAYS * DAY_MS).toISOString(),
    }));
  }

  restoreProfile(id) {
    this.#getTrashed(id);
    this.assertRoom();
    this.#statements.setDeletedAt.run(null, id);
    logger.info('Perfil restaurado da lixeira', { id });
    return this.getProfileById(id);
  }

  /** Apaga de vez quem já passou do prazo na lixeira. */
  async purgeExpired(now = Date.now()) {
    for (const { id, expires_at: expiresAt } of this.getTrash()) {
      if (Date.parse(expiresAt) <= now) await this.deleteProfile(id);
    }
  }

  /** Apaga de vez o perfil e a pasta dele (cookies, logins). Só vale para quem está na lixeira. */
  async deleteProfile(id) {
    const { userDataDir } = this.#getTrashed(id);
    // O banco vai primeiro: assim ninguém restaura o perfil enquanto a pasta é apagada.
    this.#statements.delete.run(id);
    try {
      // No Windows os arquivos podem ficar presos por um instante após fechar o navegador.
      await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      logger.info('Perfil apagado de vez', { id });
      return { id, folderRemoved: true };
    } catch (error) {
      logger.error(`Perfil ${id} apagado, mas a pasta ficou em ${userDataDir}`, error);
      return { id, folderRemoved: false };
    }
  }

  /**
   * JSON completo do perfil, inclusive a senha do proxy em texto puro: `warnings` avisa.
   * Cookies e logins não entram: eles ficam na pasta do perfil.
   */
  exportProfile(id) {
    const profile = this.getProfileById(id);
    logger.info('Perfil exportado', { id });
    return withExportWarnings(profile);
  }

  /** Lista com o JSON completo de todos os perfis. */
  exportAllProfiles() {
    const profiles = this.getAllProfiles();
    logger.info('Todos os perfis exportados', { total: profiles.length });
    return profiles.map(withExportWarnings);
  }

  /**
   * Cria um perfil novo a partir do JSON do exportProfile (texto ou objeto).
   * O novo perfil recebe id, pasta e datas próprios; os do JSON são ignorados.
   * Exportações antigas trazem campos de fingerprint que não existem mais: também são ignorados.
   * A semente do JSON é mantida, salvo se um perfil daqui já a usa. `warnings` explica quando a identidade mudou.
   */
  async importProfile(jsonData) {
    const data = readImportData(jsonData);
    const { name, proxy, fingerprint_config, tags, group_name, notes, engine, hardware_identity, identity_slot } = data;
    const seed = seedFromExport(data);
    const profile = await this.createProfile(name, proxy, {
      fingerprint_config: withoutRemovedFields(fingerprint_config), tags, group_name, notes, engine, seed, hardware_identity, identity_slot,
    });
    const warnings = [];
    if (seed === undefined) warnings.push('O arquivo não traz a semente nem o id do perfil: ele recebeu uma identidade nova.');
    else if (profile.seed !== seed) warnings.push('Já existe aqui um perfil com esta identidade, talvez na lixeira: a cópia recebeu uma identidade nova.');
    logger.info('Perfil importado', { id: profile.id, newIdentity: warnings.length > 0 });
    return { ...profile, warnings };
  }

  /** O limite do plano. A lixeira não conta. */
  assertRoom() {
    const max = this.#maxProfiles();
    if (this.countProfiles() < max) return;
    throw new ConflictError(`O seu plano permite até ${max} perfis. Apague um ou aumente o plano para continuar.`, 'PROFILE_LIMIT_REACHED');
  }

  /** A semente pedida, se estiver livre; senão, uma sorteada. */
  #freeSeed(wanted) {
    const inUse = (seed) => this.#statements.seedInUse.get(seed) !== undefined;
    return wanted === undefined || inUse(wanted) ? randomSeed(inUse) : wanted;
  }

  #freeSlot() {
    return leastUsedSlot(this.#statements.identities.all().map((row) => ({
      ...row, hardware_identity: row.hardware_identity && JSON.parse(row.hardware_identity),
    })));
  }

  #getTrashed(id) {
    const row = this.#statements.trashedById.get(id);
    if (!row) throw new NotFoundError(`Perfil não está na lixeira: ${id}`);
    return this.#toProfile(row);
  }

  /**
   * Decide o proxy a partir do texto ("proxy") ou do cadastro ("proxy_id"). Um campo igual
   * ao atual conta como não enviado: quem lê o perfil, muda um dos dois e devolve tudo
   * consegue o que quer. Valida já, mas só cadastra o proxy quando a função devolvida é chamada.
   */
  #proxyChoice({ proxy, proxy_id: proxyId }, current = { proxy: null, proxy_id: null }) {
    const text = proxy === maskProxy(current.proxy) ? current.proxy : normalizeProxy(proxy);
    const textChanged = proxy !== undefined && text !== current.proxy;
    const idChanged = proxyId !== undefined && (proxyId || null) !== current.proxy_id;
    if (idChanged && proxyId) this.#proxies.get(proxyId); // lança se não existir
    if (textChanged && idChanged && text !== (proxyId ? this.#proxies.getText(proxyId) : null)) {
      throw new ValidationError('Envie proxy ou proxy_id, não os dois com valores diferentes');
    }
    if (idChanged) return () => proxyId || null;
    if (textChanged) return () => (text ? this.#proxies.findOrCreate(text) : null);
    return () => current.proxy_id;
  }

  /** Caminho absoluto da pasta, recusando qualquer coisa fora da pasta de perfis. */
  #resolveFolder(relativeDir) {
    const folder = path.resolve(this.#profilesDir, relativeDir);
    if (path.dirname(folder) !== this.#profilesDir) {
      throw new Error(`Pasta de perfil fora do local permitido: ${relativeDir}`);
    }
    return folder;
  }

  #toProfile(row) {
    const { text, unreadable } = row.proxy_id ? this.#proxies.readText(row.proxy_id) : { text: null, unreadable: false };
    return {
      ...row,
      proxy: text,
      proxy_unreadable: unreadable,
      userDataDir: this.#resolveFolder(row.userDataDir),
      fingerprint_config: JSON.parse(row.fingerprint_config),
      hardware_identity: row.hardware_identity && JSON.parse(row.hardware_identity),
      tags: JSON.parse(row.tags),
    };
  }
}
