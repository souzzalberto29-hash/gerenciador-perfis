import { v4 as uuidv4 } from 'uuid';
import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { formatProxy, PASSWORD_MASK } from '../utils/proxy.js';
import { normalizeTags } from '../utils/tags.js';
import { findAlerts } from './alerts.js';
import { normalizeConnection, normalizeProxyName, normalizeRotationUrl, parseProxyLine } from './proxyInput.js';
import { openSecrets, SecretUnreadableError } from './secrets.js';

export const MAX_IMPORT_LINES = 5000;

/** Tudo menos os segredos: deles, só se existem. */
const PUBLIC_COLUMNS = `
  id, type, host, port, username, name, tags,
  password IS NOT NULL AS has_password, rotation_url IS NOT NULL AS has_rotation_url,
  last_test_at, last_test_ok, last_test_error, last_success_at, last_ip, last_country,
  previous_country, accepted_country, last_timezone, last_latency_ms, rotation_requested_at, created_at, updated_at
`;

const CLEAR_RESULTS = `
  last_test_at = NULL, last_test_ok = NULL, last_test_error = NULL, last_success_at = NULL, last_ip = NULL,
  last_country = NULL, previous_country = NULL, accepted_country = NULL, last_timezone = NULL, last_latency_ms = NULL, rotation_requested_at = NULL
`;

/** Cadastro de proxies. Nada do que ele lista contém senha ou link de rotação. */
export class ProxyStore {
  #db;
  #secrets;
  #sql;

  constructor(db) {
    this.#db = db;
    this.#secrets = openSecrets(db);
    this.#sql = {
      all: db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM proxies ORDER BY created_at DESC, rowid DESC`),
      byId: db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM proxies WHERE id = ?`),
      sameAddress: db.prepare(
        'SELECT id FROM proxies WHERE host = @host AND port = @port AND type = @type AND username IS @username',
      ),
      profiles: db.prepare('SELECT id, name, proxy_id FROM profiles WHERE proxy_id IS NOT NULL AND deleted_at IS NULL ORDER BY name'),
      sameExit: db.prepare(`
        SELECT other.id FROM proxies AS mine JOIN proxies AS other ON other.id = mine.id OR (
          other.last_ip = mine.last_ip AND (other.rotation_requested_at IS NULL OR other.rotation_requested_at < other.last_success_at)
        ) WHERE mine.id = ?
      `).pluck(),
      liveProfiles: db.prepare('SELECT id, name, proxy_id FROM profiles WHERE deleted_at IS NULL ORDER BY name'),
      trashed: db.prepare('SELECT COUNT(*) FROM profiles WHERE proxy_id = ? AND deleted_at IS NOT NULL').pluck(),
      insert: db.prepare(`
        INSERT INTO proxies (id, type, host, port, username, name, tags, created_at, updated_at)
        VALUES (@id, @type, @host, @port, @username, @name, @tags, @now, @now)
      `),
      update: db.prepare(`
        UPDATE proxies SET type = @type, host = @host, port = @port, username = @username,
          name = @name, tags = @tags, updated_at = @now
        WHERE id = @id
      `),
      clearResults: db.prepare(`UPDATE proxies SET ${CLEAR_RESULTS} WHERE id = ?`),
      delete: db.prepare('DELETE FROM proxies WHERE id = ?'),
      testOk: db.prepare(`
        UPDATE proxies SET last_test_at = @now, last_test_ok = 1, last_test_error = NULL, last_success_at = @now,
          last_ip = @ip, previous_country = COALESCE(last_country, previous_country),
          accepted_country = COALESCE(accepted_country, last_country, @country),
          last_country = COALESCE(@country, last_country), last_timezone = @timezone, last_latency_ms = @latencyMs
        WHERE id = @id
      `),
      testFailed: db.prepare(
        'UPDATE proxies SET last_test_at = @now, last_test_ok = 0, last_test_error = @error WHERE id = @id',
      ),
      acceptCountry: db.prepare('UPDATE proxies SET accepted_country = last_country WHERE id = ?'),
      purchases: db.prepare('SELECT proxy_id, kind, country, expired, expires_at, late_since FROM purchases'),
      purchased: db.prepare('SELECT expired FROM purchases WHERE proxy_id = ?').pluck(),
      otherProfile: db.prepare('SELECT name, deleted_at FROM profiles WHERE proxy_id = ? AND id IS NOT ? ORDER BY deleted_at IS NOT NULL'),
      rotated: db.prepare('UPDATE proxies SET rotation_requested_at = ? WHERE id = ?'),
    };
  }

  /** Todos, com os perfis que usam cada um e os alertas. */
  list() {
    return this.#describe(this.#sql.all.all());
  }

  /** Lança NotFoundError se não existir. */
  get(id) {
    return this.#describe([this.#row(id)])[0];
  }

  /** Ids dos proxies que saem pelo mesmo IP deste, com ele. O IP de quem girou depois do teste não vale mais. */
  sameExit(id) {
    return this.#sql.sameExit.all(id);
  }

  /** Todos os perfis fora da lixeira, com ou sem proxy. */
  liveProfiles() {
    return this.#sql.liveProfiles.all();
  }

  /** Dados para conectar, com a senha. Não devolva pela API nem escreva em log. Lança SecretUnreadableError. */
  getConnection(id) {
    const { type, host, port, username } = this.#row(id);
    return { type, host, port, username, password: this.#secrets.password(id) };
  }

  /** O campo "proxy" dos perfis: texto completo, com a senha. */
  getText(id) {
    return formatProxy(this.getConnection(id));
  }

  /**
   * O mesmo texto para montar um perfil. Senha ilegível não é "sem proxy": o texto vem com ela
   * escondida, e `unreadable` impede o perfil de abrir.
   */
  readText(id) {
    try {
      return { text: this.getText(id), unreadable: false };
    } catch (error) {
      if (!(error instanceof SecretUnreadableError)) throw error;
      return { text: formatProxy({ ...this.#row(id), password: PASSWORD_MASK }), unreadable: true };
    }
  }

  /** Segredo: não devolva pela API nem escreva em log. */
  getRotationUrl(id) {
    this.#row(id);
    return this.#secrets.rotationUrl(id);
  }

  /** Aceita "proxy" (texto) ou os campos separados. */
  create(data) {
    const { proxy, name, tags = [], rotation_url: rotationUrl } = data ?? {};
    const connection = proxy === undefined ? normalizeConnection(data ?? {}) : parseProxyLine(proxy);
    if (this.#findSame(connection)) throw new ConflictError('Este proxy já está cadastrado', 'PROXY_DUPLICATE');
    const id = this.#insert(connection, {
      name: normalizeProxyName(name), tags: normalizeTags(tags), rotationUrl: normalizeRotationUrl(rotationUrl),
    });
    logger.info('Proxy criado', { id });
    return this.get(id);
  }

  /** Para o campo "proxy" dos perfis: usa o cadastrado igual ou cadastra um novo. */
  findOrCreate(text) {
    const connection = parseProxyLine(text);
    return this.#findSame(connection) ?? this.#insert(connection);
  }

  /** Para a proxy comprada aqui: usa a cadastrada igual ou cadastra. */
  receive(data, name) {
    const connection = normalizeConnection(data);
    return this.#findSame(connection) ?? this.#insert(connection, { name });
  }

  /** Proxy comprada aqui serve a um perfil só. Conta também quem está na lixeira, que pode voltar. */
  assertFreeFor(id, profileId = null) {
    if (this.#sql.purchased.get(id) === undefined) return;
    const other = this.#sql.otherProfile.get(id, profileId);
    if (!other) return;
    throw new ConflictError(`Esta proxy foi comprada para um perfil só e já está no perfil ${other.name}${other.deleted_at ? ', na lixeira' : ''}.`, 'PROXY_EXCLUSIVE');
  }

  /** Altera só os campos enviados. Senha e link: undefined mantém, vazio apaga. */
  update(id, data) {
    const current = this.#row(id);
    const { type, host, port, username, password, name, tags, rotation_url: rotationUrl } = data ?? {};
    if ([type, host, port, username, password, name, tags, rotationUrl].every((value) => value === undefined)) {
      throw new ValidationError('Envie ao menos um campo do proxy');
    }
    // Tirar o usuário tira também a senha guardada, que não serve sem ele.
    const keptPassword = () => (username === null || username === '' ? null : this.#secrets.password(id));
    const connection = normalizeConnection({
      type: type ?? current.type,
      host: host ?? current.host,
      port: port ?? current.port,
      username: username === undefined ? current.username : username,
      // A guardada só é lida se for preciso: se estiver ilegível, basta enviar outra.
      password: password === undefined ? keptPassword() : password,
    });
    const next = {
      name: name === undefined ? current.name : normalizeProxyName(name),
      tags: JSON.stringify(tags === undefined ? JSON.parse(current.tags) : normalizeTags(tags)),
    };
    const newRotationUrl = rotationUrl === undefined ? undefined : normalizeRotationUrl(rotationUrl);
    const same = this.#findSame(connection);
    if (same !== id && this.#sql.purchased.get(id) !== undefined) {
      throw new ConflictError('Esta proxy foi comprada aqui: só dá para mudar o apelido e as etiquetas.', 'PROXY_PURCHASED');
    }
    if (same && same !== id) throw new ConflictError('Já existe outro proxy com estes dados', 'PROXY_DUPLICATE');

    this.#db.transaction(() => {
      const { password: newPassword, ...address } = connection;
      this.#sql.update.run({ id, ...address, ...next, now: new Date().toISOString() });
      this.#secrets.write(id, {
        password: this.#secrets.hasPassword(id, newPassword) ? undefined : newPassword, rotationUrl: newRotationUrl,
      });
      // Outro endereço ou outra conta: o IP e o país do teste antigo não valem mais.
      if (same !== id) this.#sql.clearResults.run(id);
    })();
    logger.info('Proxy alterado', { id });
    return this.get(id);
  }

  delete(id) {
    const { profiles } = this.get(id);
    if (profiles.length) {
      throw new ConflictError(`Este proxy está em uso por ${profiles.length} perfil(is). Troque o proxy deles antes.`, 'PROXY_IN_USE');
    }
    const trashed = this.#sql.trashed.get(id);
    if (trashed) {
      throw new ConflictError(`Este proxy está guardado para ${trashed} perfil(is) na lixeira. Apague-os de vez antes.`, 'PROXY_IN_USE');
    }
    if (this.#sql.purchased.get(id) === 0) {
      throw new ConflictError('Esta proxy foi comprada aqui e ainda está valendo. Dá para apagar depois que ela vencer.', 'PROXY_PURCHASED');
    }
    this.#sql.delete.run(id);
    logger.info('Proxy apagado', { id });
    return { id };
  }

  /**
   * Cadastra uma lista colada, uma linha por proxy. Uma linha ruim não impede as outras.
   * @returns {{ created: number, duplicates: number, rejected: number,
   *   lines: { line: number, status: 'created'|'duplicate'|'rejected', id?: string, reason?: string }[] }}
   */
  importList(data) {
    const { text, default_type: defaultType = 'http', tags = [] } = data ?? {};
    if (typeof text !== 'string' || !text.trim()) throw new ValidationError('Cole ao menos um proxy');
    if (!['http', 'socks5'].includes(defaultType)) throw new ValidationError('default_type deve ser http ou socks5');
    const cleanTags = normalizeTags(tags);
    const filled = text.split(/\r\n|\r|\n/).map((content, i) => ({ line: i + 1, content })).filter((l) => l.content.trim());
    if (filled.length > MAX_IMPORT_LINES) throw new ValidationError(`Cole no máximo ${MAX_IMPORT_LINES} proxies por vez`);

    const importLine = ({ line, content }) => {
      let connection;
      try {
        connection = parseProxyLine(content, defaultType);
      } catch (error) {
        if (!(error instanceof ValidationError)) throw error;
        return { line, status: 'rejected', reason: error.message };
      }
      const existing = this.#findSame(connection);
      if (existing) return { line, status: 'duplicate', id: existing };
      return { line, status: 'created', id: this.#insert(connection, { tags: cleanTags }) };
    };
    const lines = this.#db.transaction(() => filled.map(importLine))();
    const count = (status) => lines.filter((l) => l.status === status).length;
    const totals = { created: count('created'), duplicates: count('duplicate'), rejected: count('rejected') };
    logger.info('Proxies importados', totals);
    return { ...totals, lines };
  }

  /** @param {{ ip: string, country: string|null, timezone: string|null, latencyMs: number }} result */
  recordSuccess(id, result) {
    this.#sql.testOk.run({ id, ...result, now: new Date().toISOString() });
  }

  /** O IP e o país do último sucesso continuam guardados. */
  recordFailure(id, error) {
    this.#sql.testFailed.run({ id, error, now: new Date().toISOString() });
  }

  /** O usuário confirmou que quer abrir com o país novo. */
  acceptCountry(id) {
    this.#sql.acceptCountry.run(id);
  }

  recordRotation(id) {
    this.#sql.rotated.run(new Date().toISOString(), id);
  }

  #row(id) {
    const row = this.#sql.byId.get(id);
    if (!row) throw new NotFoundError('Proxy não encontrado');
    return row;
  }

  #findSame(connection) {
    const { password, ...address } = connection;
    return this.#sql.sameAddress.all(address).find(({ id }) => this.#secrets.hasPassword(id, password))?.id;
  }

  #insert({ password, ...address }, { name = '', tags = [], rotationUrl = null } = {}) {
    const id = uuidv4();
    this.#db.transaction(() => {
      this.#sql.insert.run({ id, ...address, name, tags: JSON.stringify(tags), now: new Date().toISOString() });
      this.#secrets.write(id, { password, rotationUrl });
    })();
    return id;
  }

  #describe(rows) {
    const profiles = this.#sql.profiles.all();
    const usedBy = Map.groupBy(profiles, (profile) => profile.proxy_id);
    const alerts = findAlerts(this.#sql.all.all(), usedBy);
    const purchases = new Map(this.#sql.purchases.all().map(({ proxy_id: id, expired, ...purchase }) => [id, { ...purchase, expired: Boolean(expired) }]));
    return rows.map((row) => ({
      ...row,
      address: formatProxy({ ...row, username: null }),
      tags: JSON.parse(row.tags),
      has_password: Boolean(row.has_password),
      has_rotation_url: Boolean(row.has_rotation_url),
      last_test_ok: row.last_test_ok === null ? null : Boolean(row.last_test_ok),
      purchase: purchases.get(row.id) ?? null, // comprada aqui: tipo, país e vencimento
      profiles: (usedBy.get(row.id) ?? []).map(({ id, name }) => ({ id, name })),
      alerts: [...this.#secrets.alerts(row.id), ...(alerts.get(row.id) ?? [])],
    }));
  }
}
