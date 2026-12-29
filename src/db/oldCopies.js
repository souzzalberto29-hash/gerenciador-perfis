import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../utils/logger.js';

/** A partir desta versão do banco, os segredos são criptografados. */
const SEALED_SINCE = 9;

/**
 * Cópias feitas antes de atualizar o banco (profiles.db.v8-<data>.bak) que têm senhas em texto puro.
 * Inclui a que foi feita logo antes da própria migração 009.
 * @returns {{ name: string, created_at: string }[]} da mais nova para a mais antiga
 */
export function listOldCopies(dbPath) {
  const dir = path.dirname(dbPath);
  const prefix = `${path.basename(dbPath)}.v`;
  return fs.readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && /^\d+-.*\.bak$/.test(name.slice(prefix.length))
      && parseInt(name.slice(prefix.length), 10) < SEALED_SINCE)
    .map((name) => ({ name, created_at: fs.statSync(path.join(dir, name)).mtime.toISOString() }))
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Apaga só as cópias pedidas pelo nome, e só se estiverem na lista acima. */
export function deleteOldCopies(dbPath, names) {
  const targets = listOldCopies(dbPath).filter(({ name }) => names.includes(name));
  for (const { name } of targets) fs.rmSync(path.join(path.dirname(dbPath), name));
  return targets.length;
}

/** Por que as cópias ainda não podem ser apagadas, ou null. Na dúvida, elas ficam: podem ser o único lugar com os dados. */
function reasonToKeep(db, secretsReady) {
  if (!secretsReady) return 'há senhas de proxy ilegíveis ou ainda sem criptografia';
  // Banco vazio com cópias ao lado: o arquivo pode ter se perdido e nascido de novo.
  const empty = !db.prepare('SELECT EXISTS (SELECT 1 FROM profiles) OR EXISTS (SELECT 1 FROM proxies)').pluck().get();
  if (empty) return 'o banco atual está vazio';
  if (db.pragma('integrity_check', { simple: true }) !== 'ok') return 'o banco atual está com defeito';
  return null;
}

/**
 * Ao abrir o banco, já migrado: apaga sozinho as cópias com senhas em texto puro. Nunca impede de abrir;
 * o que não der para apagar agora fica para a próxima abertura, e a tela Proxies continua oferecendo.
 * @param {boolean} secretsReady o que prepareSecrets devolveu
 */
export function removeOldCopies(db, dbPath, secretsReady) {
  try {
    const copies = listOldCopies(dbPath);
    if (!copies.length) return;
    const reason = reasonToKeep(db, secretsReady);
    if (reason) {
      logger.warn('Cópias antigas do banco, com senhas em texto puro, foram mantidas', { reason, files: copies.map(({ name }) => name) });
      return;
    }
    for (const { name } of copies) {
      try {
        // 0 = outra cópia do programa, abrindo junto, já apagou
        if (deleteOldCopies(dbPath, [name])) logger.info('Cópia antiga do banco apagada: tinha senhas de proxy em texto puro', { file: name });
      } catch (error) {
        logger.warn('Não foi possível apagar uma cópia antiga do banco. Nova tentativa na próxima abertura', { file: name, code: error.code });
      }
    }
  } catch (error) {
    logger.warn('Falha ao procurar cópias antigas do banco. Nova tentativa na próxima abertura', { code: error.code, message: error.message });
  }
}
