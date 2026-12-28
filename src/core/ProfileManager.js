import fs from 'node:fs/promises';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { parseProxy } from '../utils/proxy.js';
import { buildFingerprint } from './fingerprint.js';

function normalizeName(name) {
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('name é obrigatório');
  return name.trim();
}

function normalizeProxy(proxy) {
  return parseProxy(proxy) ? proxy.trim() : null;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string')) {
    throw new ValidationError('tags deve ser uma lista de textos');
  }
  return [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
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

/** Cria, lê, altera e apaga perfis: a linha no banco e a pasta isolada de cada um. */
export class ProfileManager {
  #profilesDir;
  #statements;

  constructor({ db, profilesDir }) {
    this.#profilesDir = path.resolve(profilesDir);
    this.#statements = {
      insert: db.prepare(`
        INSERT INTO profiles
          (id, name, proxy, userDataDir, fingerprint_config, tags, notes, created_at, updated_at)
        VALUES
          (@id, @name, @proxy, @userDataDir, @fingerprint_config, @tags, @notes, @created_at, @updated_at)
      `),
      all: db.prepare('SELECT * FROM profiles ORDER BY created_at DESC, rowid DESC'),
      count: db.prepare('SELECT COUNT(*) FROM profiles').pluck(),
      byId: db.prepare('SELECT * FROM profiles WHERE id = ?'),
      update: db.prepare(`
        UPDATE profiles
        SET name = @name, proxy = @proxy, fingerprint_config = @fingerprint_config,
            tags = @tags, notes = @notes, updated_at = @updated_at
        WHERE id = @id
      `),
      delete: db.prepare('DELETE FROM profiles WHERE id = ?'),
    };
  }

  /**
   * @param {string} name
   * @param {string|null} proxy "ip:porta" ou "ip:porta:usuario:senha"
   * @param {{ fingerprint_config?: object, tags?: string[], notes?: string }} options
   */
  async createProfile(name, proxy = null, options = {}) {
    const { fingerprint_config = {}, tags = [], notes = '' } = options;
    const id = uuidv4();
    const now = new Date().toISOString();
    const row = {
      id,
      name: normalizeName(name),
      proxy: normalizeProxy(proxy),
      userDataDir: id,
      fingerprint_config: JSON.stringify(buildFingerprint(fingerprint_config)),
      tags: JSON.stringify(normalizeTags(tags)),
      notes: normalizeNotes(notes),
      created_at: now,
      updated_at: now,
    };

    const folder = this.#resolveFolder(row.userDataDir);
    await fs.mkdir(folder, { recursive: true });
    try {
      this.#statements.insert.run(row);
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
   * Altera só os campos enviados: name, proxy, fingerprint_config, tags, notes.
   * Em fingerprint_config, o que não for enviado mantém o valor atual.
   */
  updateProfile(id, data) {
    const current = this.getProfileById(id);
    const { name, proxy, fingerprint_config, tags, notes } = data ?? {};
    if ([name, proxy, fingerprint_config, tags, notes].every((value) => value === undefined)) {
      throw new ValidationError('Envie ao menos um campo: name, proxy, fingerprint_config, tags ou notes');
    }

    this.#statements.update.run({
      id,
      name: name === undefined ? current.name : normalizeName(name),
      proxy: proxy === undefined ? current.proxy : normalizeProxy(proxy),
      fingerprint_config: JSON.stringify(buildFingerprint(fingerprint_config, current.fingerprint_config)),
      tags: JSON.stringify(tags === undefined ? current.tags : normalizeTags(tags)),
      notes: notes === undefined ? current.notes : normalizeNotes(notes),
      updated_at: new Date().toISOString(),
    });
    logger.info('Perfil alterado', { id });
    return this.getProfileById(id);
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
    const { name, proxy, fingerprint_config, tags, notes } = readImportData(jsonData);
    const profile = await this.createProfile(name, proxy, { fingerprint_config, tags, notes });
    logger.info('Perfil importado', { id: profile.id });
    return profile;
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
      userDataDir: this.#resolveFolder(row.userDataDir),
      fingerprint_config: JSON.parse(row.fingerprint_config),
      tags: JSON.parse(row.tags),
    };
  }
}
