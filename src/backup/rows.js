import fs from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDatabase } from '../db/database.js';
import { logger } from '../utils/logger.js';
import { BackupError, corrupted } from './errors.js';
import { isSafeName } from './safePath.js';

/** Cópia do banco feita pelo próprio SQLite, com o programa em uso, e já conferida. */
export async function snapshotDatabase(db, file) {
  await db.backup(file);
  const copy = new Database(file);
  try {
    copy.pragma('journal_mode = DELETE'); // um arquivo só, sem -wal ao lado
    if (copy.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('A cópia do banco saiu com defeito');
    return copy.prepare('SELECT id, name, number, userDataDir FROM profiles ORDER BY number').all();
  } finally {
    copy.close();
  }
}

/** Abre uma cópia do banco do backup. Se ele é de uma versão antiga, a cópia é atualizada; o backup não muda. */
export async function openBackupDatabase(source, workDir) {
  const file = path.join(workDir, 'profiles.db');
  await fs.copyFile(source, file);
  try {
    return openDatabase(file);
  } catch (error) {
    if (/versão mais nova/.test(error.message)) {
      throw new BackupError('Este backup foi feito por uma versão mais nova do programa. Atualize o programa para restaurar.', 'BACKUP_NEWER', { cause: error });
    }
    throw corrupted('o banco não abre');
  }
}

export const readProfileRow = (db, id) => db.prepare('SELECT * FROM profiles WHERE id = ?').get(id);
const readProxyRow = (db, id) => db.prepare('SELECT * FROM proxies WHERE id = ?').get(id);

/** Grava a linha como está, coluna por coluna. A senha do proxy passa sem ser lida: continua como estava guardada. */
function writeRow(db, table, row) {
  const names = Object.keys(row).map((name) => `"${name.replaceAll('"', '""')}"`);
  const updates = names.map((name) => `${name} = excluded.${name}`).join(', ');
  db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')}) ON CONFLICT (id) DO UPDATE SET ${updates}`)
    .run(...Object.values(row));
}

/** O que falta para o perfil existir de novo. O proxy só vem se não estiver mais no cadastro. */
export function readFromBackup(backupDb, id) {
  const profile = readProfileRow(backupDb, id);
  if (!profile || !isSafeName(profile.userDataDir)) throw corrupted('o perfil não está no banco do backup');
  return { profile, proxy: profile.proxy_id ? readProxyRow(backupDb, profile.proxy_id) : undefined };
}

/**
 * Põe o perfil no banco, fora da lixeira. Um proxy que ainda existe não é alterado: a senha
 * atual dele vale mais que a do backup. Devolve o id do proxy que precisou ser recriado.
 */
export function writeProfile(db, { profile, proxy }) {
  return db.transaction(() => {
    const current = readProfileRow(db, profile.id);
    let created = null;
    if (profile.proxy_id && !readProxyRow(db, profile.proxy_id)) {
      // Seguir sem o proxy faria o perfil sair pelo IP real.
      if (!proxy) throw new BackupError('O proxy que este perfil usava foi apagado. Nada foi alterado.', 'PROXY_MISSING');
      writeRow(db, 'proxies', proxy);
      created = proxy.id;
    }
    const taken = db.prepare('SELECT 1 FROM profiles WHERE number = ? AND id <> ?').get(profile.number, profile.id);
    const number = current?.number ?? (taken ? db.prepare('SELECT MAX(number) + 1 FROM profiles').pluck().get() : profile.number);
    writeRow(db, 'profiles', { ...profile, number, userDataDir: current?.userDataDir ?? profile.userDataDir, deleted_at: null });
    return created;
  }).immediate();
}

/** Proxies do backup que não existem mais aqui, nem com outro id. */
export function addMissingProxies(db, backupDb) {
  const same = db.prepare('SELECT 1 FROM proxies WHERE id = @id OR (type = @type AND host = @host AND port = @port AND username IS @username)');
  return db.transaction(() => {
    const missing = backupDb.prepare('SELECT * FROM proxies').all()
      .filter(({ id, type, host, port, username }) => !same.get({ id, type, host, port, username }));
    for (const row of missing) writeRow(db, 'proxies', row);
    return missing.map((row) => row.id);
  }).immediate();
}

/**
 * A senha pode ter sido trancada com uma chave que este Windows não abre. Nesse caso ela é
 * apagada, para o proxy pedir de novo, em vez de derrubar a lista de perfis inteira.
 * @returns {boolean} true se a senha se perdeu
 */
export function dropUnreadableSecrets(db, proxyStore, id) {
  const lost = (column, read) => {
    const stored = db.prepare(`SELECT ${column} FROM proxies WHERE id = ?`).pluck().get(id);
    if (stored === null) return false;
    try {
      if (read()) return false;
    } catch {
      // o motivo não vai para o log: poderia citar o segredo
    }
    db.prepare(`UPDATE proxies SET ${column} = NULL WHERE id = ?`).run(id);
    logger.warn('Segredo do proxy não abriu depois de restaurar: precisa ser digitado de novo', { id, column });
    return true;
  };
  const password = lost('password', () => proxyStore.getConnection(id).password !== null);
  const link = lost('rotation_url', () => proxyStore.getRotationUrl(id));
  return password || link;
}
