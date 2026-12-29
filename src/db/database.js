import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { prepareSecrets } from '../proxy/secrets.js';
import { logger } from '../utils/logger.js';
import { MIGRATIONS } from './migrations/index.js';
import { removeOldCopies } from './oldCopies.js';

/** Criar a chave dos segredos pode levar alguns segundos, e outra cópia do programa precisa esperar. */
const BUSY_TIMEOUT_MS = 20000;

const readVersion = (db) => db.pragma('user_version', { simple: true });

/** Cópia exata do banco, ao lado dele. Até a versão 8, contém as senhas em texto puro, e some depois da migração (ver oldCopies.js). */
function backup(db, dbPath, version) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = `${dbPath}.v${version}-${stamp}.bak`;
  fs.writeFileSync(file, db.serialize(), { flag: 'wx', mode: 0o600 });
  logger.info('Cópia do banco feita', { file });
}

/** Cópia avulsa, com o banco fechado. */
export function copyDatabase(dbPath) {
  const db = new Database(dbPath, { timeout: BUSY_TIMEOUT_MS });
  try {
    backup(db, dbPath, readVersion(db));
  } finally {
    db.close();
  }
}

/** Leva o banco até a última versão. Ou tudo dá certo, ou nada muda. */
function migrate(db, dbPath) {
  const latest = MIGRATIONS.length;
  // "immediate" segura o banco: outra cópia do programa espera e encontra tudo pronto.
  db.transaction(() => {
    const version = readVersion(db);
    if (version > latest) {
      throw new Error('Este banco foi criado por uma versão mais nova do programa. Atualize o programa para abrir.');
    }
    if (version === latest) return;

    const hasData = db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'").pluck().get() > 0;
    if (hasData) backup(db, dbPath, version);
    for (const up of MIGRATIONS.slice(version)) up(db);
    db.pragma(`user_version = ${latest}`);
    if (hasData) logger.info('Banco atualizado', { from: version, to: latest });
  }).immediate();
}

/** Abre (ou cria) o banco e aplica as migrações que faltam. */
export function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { timeout: BUSY_TIMEOUT_MS });
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('secure_delete = ON'); // o que é apagado ou trocado vira zeros no arquivo
    migrate(db, dbPath);
    removeOldCopies(db, dbPath, prepareSecrets(db));
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
