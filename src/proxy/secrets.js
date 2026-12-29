import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import path from 'node:path';
import { createKeyring, KeyUnavailableError } from '../security/keyring.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/**
 * Único lugar que lê e grava a senha e o link de rotação dos proxies.
 *
 * Formato no banco:
 *   v1:<base64 de IV + autenticação + conteúdo>   AES-256-GCM
 *   v0:<texto puro>   veio de uma versão antiga e ainda não foi protegido; só a migração 009 cria
 * Qualquer outra coisa é recusada.
 */
const SEALED = 'v1:';
const PENDING = 'v0:';
const FIELDS = ['password', 'rotation_url'];
const KEY_FILE = 'proxies.key';
const IV_BYTES = 12;
const TAG_BYTES = 16;

const isPending = (stored) => typeof stored === 'string' && stored.startsWith(PENDING);

const MESSAGES = {
  password: 'A senha deste proxy não pode ser lida neste computador. Em Proxies, clique em Editar e digite a senha de novo.',
  rotation_url: 'O link de rotação deste proxy não pode ser lido neste computador. Em Proxies, clique em Editar e cole o link de novo.',
};
const KEY_BUSY = 'O Windows não liberou agora a chave das senhas de proxy. Feche o programa e abra de novo.';

export class SecretUnreadableError extends AppError {
  constructor(message) {
    super(message, { status: 409, code: 'PROXY_SECRET_UNREADABLE' });
  }
}

/** Prende o valor ao lugar dele: copiado para outro proxy ou outro campo, não abre. */
const placeOf = (id, field) => Buffer.from(JSON.stringify(['proxies', id, field, SEALED]));

function seal(key, id, field, value) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES }).setAAD(placeOf(id, field));
  const content = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return SEALED + Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64');
}

/** @returns {string|undefined} undefined = ilegível: sem chave, com outra chave, alterado ou fora do lugar */
function unseal(keyring, id, field, stored) {
  if (isPending(stored)) return stored.slice(PENDING.length);
  if (typeof stored !== 'string' || !stored.startsWith(SEALED)) return undefined;
  const { key } = keyring.get();
  if (!key) return undefined;
  const data = Buffer.from(stored.slice(SEALED.length), 'base64');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES })
      .setAAD(placeOf(id, field))
      .setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(data.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

/** Uma chave por conexão. O arquivo fica ao lado do banco. */
const keyrings = new WeakMap();
function keyringOf(db) {
  if (!keyrings.has(db)) keyrings.set(db, createKeyring(db.memory ? null : path.join(path.dirname(path.resolve(db.name)), KEY_FILE)));
  return keyrings.get(db);
}

/**
 * Como a migração 002 grava: em texto puro, igual à época dela. Quem protege é a 009.
 * Não use em código novo: use openSecrets.
 */
export function createProxySecrets(db) {
  const updatePassword = db.prepare('UPDATE proxies SET password = ? WHERE id = ?');
  return {
    write(id, { password }) {
      updatePassword.run(password, id);
    },
  };
}

export function openSecrets(db) {
  const keyring = keyringOf(db);
  const select = db.prepare('SELECT password, rotation_url FROM proxies WHERE id = ?');
  const update = Object.fromEntries(FIELDS.map((field) => [field, db.prepare(`UPDATE proxies SET ${field} = ? WHERE id = ?`)]));

  /** null = não tem; undefined = tem, mas está ilegível */
  const peek = (id, field, row = select.get(id)) => (row[field] === null ? null : unseal(keyring, id, field, row[field]));
  const describe = (field) => (keyring.get().status === 'unavailable' ? KEY_BUSY : MESSAGES[field]);
  const read = (id, field) => {
    const value = peek(id, field);
    if (value === undefined) throw new SecretUnreadableError(describe(field));
    return value;
  };

  return {
    /** Lança SecretUnreadableError. null só quando o proxy não tem senha mesmo. */
    password: (id) => read(id, 'password'),
    /** Lança SecretUnreadableError. */
    rotationUrl: (id) => read(id, 'rotation_url'),
    /** A senha guardada é esta? Ilegível conta como diferente. */
    hasPassword: (id, password) => peek(id, 'password') === password,
    /** Avisos para a tela, um por segredo que não pode ser lido. */
    alerts(id) {
      const row = select.get(id);
      return FIELDS.filter((field) => peek(id, field, row) === undefined)
        .map((field) => ({ type: `${field.toUpperCase()}_UNREADABLE`, message: describe(field) }));
    },
    /** Grava só o que vier: undefined mantém, null apaga. Lança KeyUnavailableError, e nunca grava em texto puro. */
    write(id, { password, rotationUrl }) {
      for (const [field, value] of [['password', password], ['rotation_url', rotationUrl]]) {
        if (value !== undefined) update[field].run(value === null ? null : seal(keyring.ensure(), id, field, value), id);
      }
    },
  };
}

/**
 * Diz se os segredos deste banco podem ser lidos aqui. Serve para conferir uma cópia restaurada:
 * abra o banco no lugar dele, com o proxies.key ao lado, e chame. Não altera nada.
 *
 * @returns {{ readable: boolean, total: number, unreadable: number, unprotected: number }}
 *   unprotected = ainda em texto puro, porque o Windows não conseguiu criar a chave
 */
export function checkSecrets(db) {
  const keyring = keyringOf(db);
  const result = { readable: true, total: 0, unreadable: 0, unprotected: 0 };
  for (const row of db.prepare('SELECT id, password, rotation_url FROM proxies').iterate()) {
    for (const field of FIELDS.filter((name) => row[name] !== null)) {
      result.total += 1;
      if (isPending(row[field])) result.unprotected += 1;
      else if (unseal(keyring, row.id, field, row[field]) === undefined) result.unreadable += 1;
    }
  }
  result.readable = result.unreadable === 0;
  return result;
}

const pendingRows = (db) => db.prepare(`
  SELECT id, password, rotation_url FROM proxies WHERE password GLOB '${PENDING}*' OR rotation_url GLOB '${PENDING}*'
`).all();

/** Quantos proxies ainda têm segredo em texto puro. */
export const countUnprotected = (db) => pendingRows(db).length;

function protectPending(db) {
  if (!pendingRows(db).length) return;
  const key = keyringOf(db).ensure();
  db.transaction(() => {
    // Lido de novo com o banco reservado: outra cópia do programa pode ter acabado de fazer isto.
    for (const row of pendingRows(db)) {
      for (const field of FIELDS.filter((name) => isPending(row[name]))) {
        const sealed = seal(key, row.id, field, row[field].slice(PENDING.length));
        db.prepare(`UPDATE proxies SET ${field} = ? WHERE id = ?`).run(sealed, row.id);
      }
    }
  }).immediate();
  logger.info('Senhas de proxy criptografadas');
}

/** Refaz o arquivo do banco, para o texto puro antigo não continuar em páginas soltas nem no WAL. */
function cleanLeftovers(db) {
  if (!db.prepare('SELECT 1 FROM secrets_cleanup').get()) return;
  db.exec('VACUUM');
  const [{ busy }] = db.pragma('wal_checkpoint(TRUNCATE)');
  if (busy) throw new Error('o banco está em uso por outro programa');
  db.exec('DELETE FROM secrets_cleanup'); // só agora: se cair antes, a próxima abertura repete
}

/**
 * Ao abrir o banco: protege o que veio de versões antigas e avisa se algo não puder ser lido. Nunca impede de abrir.
 * @returns {boolean} true se tudo está criptografado, legível e sem sobras em texto puro no arquivo
 */
export function prepareSecrets(db) {
  try {
    protectPending(db);
    cleanLeftovers(db);
  } catch (error) {
    if (error instanceof KeyUnavailableError) logger.warn('Senhas de proxy ainda sem proteção: o Windows não conseguiu criar a chave. Nova tentativa na próxima abertura');
    else logger.error('Falha ao proteger as senhas de proxy. Nova tentativa na próxima abertura', error);
  }
  const { readable, total, unreadable, unprotected } = checkSecrets(db);
  if (!readable) logger.warn('Há senhas ou links de proxy que não podem ser lidos aqui. Os perfis deles não abrem até a senha ser digitada de novo', { total, unreadable });
  return readable && unprotected === 0 && !db.prepare('SELECT 1 FROM secrets_cleanup').get();
}
