import fs from 'node:fs/promises';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { ProxyStore } from '../proxy/ProxyStore.js';
import { maskProxy, parseProxy } from '../utils/proxy.js';
import { normalizeTags } from '../utils/tags.js';
import { buildFingerprint } from './fingerprint.js';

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

  constructor({ db, profilesDir, proxyStore = new ProxyStore(db) }) {
    this.#db = db;
    this.#profilesDir = path.resolve(profilesDir);
    this.#proxies = proxyStore;
    this.#statements = {
      insert: db.prepare(`
        INSERT INTO profiles
          (id, number, name, proxy_id, userDataDir, fingerprint_config, tags, group_name, notes, created_at, updated_at)
        VALUES
          (@id, (SELECT COALESCE(MAX(number), 0) + 1 FROM profiles), @name, @proxy_id, @userDataDir,
           @fingerprint_config, @tags, @group_name, @notes, @created_at, @updated_at)
      `),
      all: db.prepare(`${SELECT} ORDER BY profiles.created_at DESC, profiles.rowid DESC`),
      count: db.prepare('SELECT COUNT(*) FROM profiles').pluck(),
      byId: db.prepare(`${SELECT} WHERE profiles.id = ?`),
      update: db.prepare(`
        UPDATE profiles
        SET name = @name, proxy_id = @proxy_id, fingerprint_config = @fingerprint_config,
            tags = @tags, group_name = @group_name, notes = @notes, updated_at = @updated_at
        WHERE id = @id
      `),
      opened: db.prepare('UPDATE profiles SET last_opened_at = ? WHERE id = ?'),
      delete: db.prepare('DELETE FROM profiles WHERE id = ?'),
    };
  }

  /**
   * @param {string} name
   * @param {string|null} proxy "ip:porta" ou "ip:porta:usuario:senha"
   * @param {{ proxy_id?: string, fingerprint_config?: object, tags?: string[], group_name?: string, notes?: string }} options
   *   proxy_id usa um proxy já cadastrado, no lugar do texto
   */
  async createProfile(name, proxy = null, options = {}) {
    const { proxy_id, fingerprint_config = {}, tags = [], group_name = '', notes = '' } = options;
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
      created_at: now,
      updated_at: now,
    };

    const findProxyId = this.#proxyChoice({ proxy, proxy_id });

    const folder = this.#resolveFolder(row.userDataDir);
    await fs.mkdir(folder, { recursive: true });
    try {
      this.#db.transaction(() => this.#statements.insert.run({ ...row, proxy_id: findProxyId() }))();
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
   * Altera só os campos enviados: name, proxy ou proxy_id, fingerprint_config, tags, group_name, notes.
   * Em fingerprint_config, o que não for enviado mantém o valor atual.
   */
  updateProfile(id, data) {
    const current = this.getProfileById(id);
    const { name, proxy, proxy_id, fingerprint_config, tags, group_name, notes } = data ?? {};
    if ([name, proxy, proxy_id, fingerprint_config, tags, group_name, notes].every((value) => value === undefined)) {
      throw new ValidationError('Envie ao menos um campo: name, proxy, proxy_id, fingerprint_config, tags, group_name ou notes');
    }

    const findProxyId = this.#proxyChoice({ proxy, proxy_id }, current);
    const row = {
      id,
      name: name === undefined ? current.name : normalizeName(name),
      fingerprint_config: JSON.stringify(buildFingerprint(fingerprint_config, current.fingerprint_config)),
      tags: JSON.stringify(tags === undefined ? current.tags : normalizeTags(tags)),
      group_name: group_name === undefined ? current.group_name : normalizeGroup(group_name),
      notes: notes === undefined ? current.notes : normalizeNotes(notes),
      updated_at: new Date().toISOString(),
    };
    this.#db.transaction(() => this.#statements.update.run({ ...row, proxy_id: findProxyId() }))();
    logger.info('Perfil alterado', { id });
    return this.getProfileById(id);
  }

  recordOpened(id) {
    this.#statements.opened.run(new Date().toISOString(), id);
  }

  /**
   * Apaga o perfil e a pasta dele (cookies, logins). Não tem volta.
   * O navegador do perfil precisa estar fechado: quem chama garante isso.
   */
  async deleteProfile(id) {
    const { userDataDir } = this.getProfileById(id);
    // O banco vai primeiro: assim ninguém abre o perfil enquanto a pasta é apagada.
    this.#statements.delete.run(id);
    try {
      // No Windows os arquivos podem ficar presos por um instante após fechar o navegador.
      await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      logger.info('Perfil apagado', { id });
      return { id, folderRemoved: true };
    } catch (error) {
      logger.error(`Perfil ${id} apagado, mas a pasta ficou em ${userDataDir}`, error);
      return { id, folderRemoved: false };
    }
  }

  /**
   * JSON completo do perfil, inclusive a senha do proxy.
   * Cookies e logins não entram: eles ficam na pasta do perfil.
   */
  exportProfile(id) {
    const profile = this.getProfileById(id);
    logger.info('Perfil exportado', { id });
    return profile;
  }

  /** Lista com o JSON completo de todos os perfis. */
  exportAllProfiles() {
    const profiles = this.getAllProfiles();
    logger.info('Todos os perfis exportados', { total: profiles.length });
    return profiles;
  }

  /**
   * Cria um perfil novo a partir do JSON do exportProfile (texto ou objeto).
   * O novo perfil recebe id, pasta e datas próprios; os do JSON são ignorados.
   */
  async importProfile(jsonData) {
    const { name, proxy, fingerprint_config, tags, group_name, notes } = readImportData(jsonData);
    const profile = await this.createProfile(name, proxy, { fingerprint_config, tags, group_name, notes });
    logger.info('Perfil importado', { id: profile.id });
    return profile;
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
    return {
      ...row,
      proxy: row.proxy_id && this.#proxies.getText(row.proxy_id),
      userDataDir: this.#resolveFolder(row.userDataDir),
      fingerprint_config: JSON.parse(row.fingerprint_config),
      tags: JSON.parse(row.tags),
    };
  }
}
