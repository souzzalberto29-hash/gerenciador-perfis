import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { logger } from '../utils/logger.js';
import { MIGRATIONS } from './migrations/index.js';

const readVersion = (db) => db.pragma('user_version', { simple: true });

/** Cópia exata do banco, ao lado dele. Contém as senhas, como o original. */
function backup(db, dbPath, version) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = `${dbPath}.v${version}-${stamp}.bak`;
  fs.writeFileSync(file, db.serialize(), { flag: 'wx', mode: 0o600 });
  logger.info('Cópia do banco feita antes de atualizar', { file });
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
  const db = new Database(dbPath);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    migrate(db, dbPath);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
