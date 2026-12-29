import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isLeftOut } from './caches.js';
import { corrupted, Interrupted } from './errors.js';
import { resolveInside } from './safePath.js';

const CHUNK = 1024 * 1024;
/** Poucos por vez: o PC continua livre para os navegadores. */
const PARALLEL = 4;

const stopIfAsked = (signal) => { if (signal?.aborted) throw new Interrupted(); };

/** Roda action para cada item, poucos por vez. No primeiro erro para, e só volta quando ninguém mais mexe em arquivo. */
async function forEach(items, action) {
  const queue = items.entries();
  let failed = false;
  const worker = async () => {
    for (const [index, item] of queue) {
      if (failed) return;
      try {
        await action(item, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: PARALLEL }, worker));
  const bad = results.find((r) => r.status === 'rejected');
  if (bad) throw bad.reason;
}

/** Arquivos de um perfil, sem caches, em ordem. Atalhos (links) não são seguidos. */
export async function listFiles(root, signal) {
  const found = [];
  const walk = async (relative) => {
    stopIfAsked(signal);
    for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (isLeftOut(child)) continue;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) found.push(child);
    }
  };
  await walk('');
  const files = new Array(found.length);
  await forEach(found, async (relative, i) => {
    stopIfAsked(signal);
    const { size, mtimeMs } = await fs.stat(path.join(root, relative));
    files[i] = { path: relative, size, mtime: Math.floor(mtimeMs) };
  });
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Lê o arquivo aos pedaços, devolve tamanho e hash e, se houver, grava em target. */
async function pump(source, target, signal) {
  const hash = createHash('sha256');
  const input = await fs.open(source, 'r');
  let output;
  try {
    if (target) output = await fs.open(target, 'wx');
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(1, (await input.stat()).size)));
    let size = 0;
    for (;;) {
      stopIfAsked(signal);
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      const part = buffer.subarray(0, bytesRead);
      hash.update(part);
      if (output) await output.writeFile(part);
      size += bytesRead;
    }
    return { size, sha256: hash.digest('hex') };
  } finally {
    await input.close();
    await output?.close();
  }
}

export const hashFile = (file, signal) => pump(file, null, signal);

/** Copia e lê de volta: só vale se o que foi gravado for igual ao que foi lido. */
export async function copyChecked(source, target, signal) {
  const read = await pump(source, target, signal);
  const written = await hashFile(target, signal);
  if (read.sha256 !== written.sha256) throw new Error('O disco de destino devolveu dados diferentes dos gravados');
  return read;
}

const makeFolders = async (root, files) => {
  for (const dir of new Set(files.map((f) => path.dirname(resolveInside(root, f.path))))) await fs.mkdir(dir, { recursive: true });
};

/**
 * Copia os arquivos listados. O que não mudou desde a cópia anterior vira um segundo nome do
 * mesmo arquivo (hardlink), sem gastar espaço. Se o disco não aceitar (exFAT), copia de novo.
 */
export async function copyFiles({ from, to, files, previous, signal }) {
  const old = new Map((previous?.files ?? []).map((f) => [f.path, f]));
  await makeFolders(to, files);
  const done = new Array(files.length);
  let written = 0;
  await forEach(files, async (file, i) => {
    stopIfAsked(signal);
    const source = resolveInside(from, file.path);
    const target = resolveInside(to, file.path);
    const before = old.get(file.path);
    if (before?.size === file.size && await reuse({ source, target, before, oldFile: resolveInside(previous.root, file.path), signal })) {
      done[i] = { ...file, sha256: before.sha256 };
      return;
    }
    done[i] = { ...file, ...await copyChecked(source, target, signal) };
    written += done[i].size;
  });
  return { files: done, written };
}

async function reuse({ source, target, before, oldFile, signal }) {
  if ((await hashFile(source, signal)).sha256 !== before.sha256) return false;
  try {
    if ((await hashFile(oldFile, signal)).sha256 !== before.sha256) return false; // a cópia antiga estragou
    await fs.link(oldFile, target);
    return true;
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    return false;
  }
}

/** Confere uma cópia guardada. Sem "full", só se os arquivos existem com o tamanho certo. */
export async function checkFiles(root, files, { full, signal } = {}) {
  await forEach(files, async (file) => {
    stopIfAsked(signal);
    const name = resolveInside(root, file.path);
    const stat = await fs.lstat(name).catch(() => null);
    if (!stat?.isFile()) throw corrupted(`falta ${file.path}`);
    if (stat.size !== file.size || (full && (await hashFile(name, signal)).sha256 !== file.sha256)) throw corrupted(`${file.path} mudou`);
  });
}

/** Copia do backup para uma pasta nova, conferindo cada arquivo com o manifesto no caminho. */
export async function restoreFiles({ from, to, files, signal }) {
  await fs.mkdir(to, { recursive: true });
  await makeFolders(to, files);
  await forEach(files, async (file) => {
    const target = resolveInside(to, file.path);
    const copied = await pump(resolveInside(from, file.path), target, signal);
    if (copied.sha256 !== file.sha256) throw corrupted(`${file.path} mudou`);
    const date = new Date(file.mtime);
    await fs.utimes(target, date, date); // assim o próximo backup sabe que nada mudou
  });
}
