import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { corrupted } from './errors.js';
import { isSafeName, isSafeRelative } from './safePath.js';

export const MANIFEST = 'manifest.json';
export const VERSION = 1;
const UNFINISHED = `${MANIFEST}.novo`;
const UNSTARTED_AFTER_MS = 60 * 60 * 1000;
/** O que cada pasta criada pelo programa é. Pasta sem um manifesto destes nunca é apagada. */
export const KIND = Object.freeze({
  root: 'gerenciador-perfis/destino', backup: 'gerenciador-perfis/backup', copy: 'gerenciador-perfis/copia',
  temporary: 'gerenciador-perfis/temporario', undo: 'gerenciador-perfis/desfazer',
});

const isHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isSize = (value) => Number.isSafeInteger(value) && value >= 0;
const isDate = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

function isFileList(files) {
  if (!Array.isArray(files)) return false;
  const seen = new Set(); // o Windows não diferencia maiúsculas: dois nomes iguais brigariam
  return files.every((f) => {
    if (!isSafeRelative(f?.path) || !isSize(f.size) || !isHash(f.sha256) || !Number.isFinite(f.mtime)) return false;
    const key = f.path.toLowerCase();
    return !seen.has(key) && seen.add(key);
  });
}

const CHECKS = {
  [KIND.root]: () => true,
  [KIND.temporary]: () => true,
  [KIND.undo]: (m) => typeof m.profile_id === 'string' && isSafeName(m.folder),
  [KIND.copy]: (m) => typeof m.profile_id === 'string' && isFileList(m.files),
  [KIND.backup]: (m) => isFileList(m.files) && m.files.some((f) => f.path === 'profiles.db') && Array.isArray(m.profiles)
    && m.profiles.every((p) => typeof p?.id === 'string' && typeof p.name === 'string'
      && (p.copy === null || (isSafeName(p.copy) && isHash(p.copy_sha256) && isSize(p.bytes) && isDate(p.copied_at)))),
};

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Grava e espera chegar ao disco. Escreve ao lado e renomeia: nunca fica pela metade. */
export async function writeJson(file, value) {
  const text = JSON.stringify(value);
  const temporary = `${file}.novo`;
  const handle = await fs.open(temporary, 'w');
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(temporary, file);
  return sha256(text);
}

export const writeManifest = (dir, kind, data) => writeJson(path.join(dir, MANIFEST), { kind, version: VERSION, ...data });

/** Lê e confere o formato. Lança um erro claro se faltar, estiver estragado ou tentar sair da pasta. */
export async function readManifest(dir, kind, expectedHash) {
  let text;
  try {
    text = await fs.readFile(path.join(dir, MANIFEST), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error; // disco com problema agora não é backup estragado
    throw corrupted('falta o manifesto');
  }
  if (expectedHash && sha256(text) !== expectedHash) throw corrupted('o manifesto mudou');
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw corrupted('manifesto ilegível');
  }
  if (manifest?.kind !== kind || typeof manifest.source !== 'string' || !isDate(manifest.created_at)) throw corrupted('manifesto de outro tipo');
  if (manifest.version !== VERSION) throw corrupted('feito por outra versão do programa');
  if (!CHECKS[kind](manifest)) throw corrupted('manifesto com conteúdo inválido');
  return manifest;
}

/**
 * Apaga uma pasta só se o manifesto dela disser que é deste tipo e deste programa. Nunca pelo nome.
 * O manifesto sai por último: se a limpeza parar no meio, a próxima ainda reconhece a pasta.
 */
export async function removeOwned(dir, kind, source) {
  const stat = await fs.lstat(dir).catch(() => null);
  if (!stat?.isDirectory()) return false;
  const manifest = await readManifest(dir, kind).catch(() => null);
  if (!manifest || manifest.source !== source) return false;
  const remove = (name) => fs.rm(path.join(dir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  for (const name of await fs.readdir(dir)) if (name !== MANIFEST) await remove(name);
  await remove(MANIFEST);
  await fs.rmdir(dir);
  return true;
}

/**
 * Se o programa morre logo depois de criar uma pasta, ela fica vazia ou só com o manifesto pela metade.
 * Só estas saem sem manifesto, e só depois de uma hora: outro programa pode estar criando a dele agora.
 * O rmdir garante: com qualquer outra coisa dentro, a pasta fica.
 */
export async function removeUnstarted(parent) {
  for (const name of await fs.readdir(parent).catch(() => [])) {
    const dir = path.join(parent, name);
    const stat = await fs.lstat(dir).catch(() => null);
    if (!stat?.isDirectory() || Date.now() - stat.mtimeMs < UNSTARTED_AFTER_MS) continue;
    try {
      const inside = await fs.readdir(dir);
      if (inside.some((file) => file !== UNFINISHED)) continue;
      if (inside.length) await fs.rm(path.join(dir, UNFINISHED), { force: true });
      await fs.rmdir(dir);
    } catch {
      // é só lixo vazio: tenta de novo na próxima limpeza
    }
  }
}
