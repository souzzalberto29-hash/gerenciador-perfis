import fs from 'node:fs';
import path from 'node:path';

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
