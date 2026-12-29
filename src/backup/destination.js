import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { noDestination } from './errors.js';
import { KIND, MANIFEST, readManifest, removeOwned, removeUnstarted, writeManifest } from './manifest.js';
import { isInside, isSafeName } from './safePath.js';

const FOLDER_NAME = 'Backup do Gerenciador de Perfis';
/** Pastas que enviam tudo para a internet. */
const SYNCED = /[\\/](onedrive|dropbox|google drive|googledrive|meu drive|my drive|iclouddrive)[^\\/]*([\\/]|$)/i;

/**
 *   <destino>/manifest.json            diz que a pasta é deste programa
 *   <destino>/backups/<data>/          um backup: manifesto, banco e chaves
 *   <destino>/perfis/<id>_<data>/      cópia de um perfil, usada por um ou mais backups
 *   <destino>/temporario/              cópias pela metade
 */
export const layout = (root) => ({
  backups: path.join(root, 'backups'), copies: path.join(root, 'perfis'), temporary: path.join(root, 'temporario'),
});

const createdNow = () => new Date().toISOString();
const isReady = (root) => readManifest(root, KIND.root).then(() => true, () => false);

/** Prepara a pasta escolhida. Se já houver outras coisas nela, cria uma subpasta só do backup. */
export async function prepareDestination(chosen, { dataDir, source }) {
  if (typeof chosen !== 'string' || !path.isAbsolute(chosen) || chosen.includes('\0')) {
    throw new ValidationError('Escreva o caminho completo da pasta, como E:\\Backup');
  }
  let root = path.resolve(chosen);
  // Confere antes de criar qualquer coisa.
  if (isInside(dataDir, root)) throw new ValidationError('Escolha uma pasta fora da pasta de dados do programa');
  try {
    await fs.mkdir(root, { recursive: true });
    const isEmpty = (await fs.readdir(root)).length === 0;
    if (!isEmpty && !await isReady(root)) root = path.join(root, FOLDER_NAME);
    // O caminho real revela um atalho que aponte para dentro da pasta de dados.
    await fs.mkdir(root, { recursive: true });
    if (isInside(await fs.realpath(dataDir), await fs.realpath(root))) {
      throw new ValidationError('Escolha uma pasta fora da pasta de dados do programa');
    }
    for (const dir of Object.values(layout(root))) await fs.mkdir(dir, { recursive: true });
    if (!await isReady(root)) await writeManifest(root, KIND.root, { source, created_at: createdNow() });
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw noDestination(error);
  }
  return root;
}

/** Sem o manifesto, a letra pode ser de outro HD ou pendrive: não grava nada nele. */
export async function assertDestination(root) {
  if (!await isReady(root)) throw noDestination();
}

export async function describeDestination(root, dataDir) {
  const [here, data, space] = await Promise.all([fs.stat(root), fs.stat(dataDir), fs.statfs(root)]);
  return { same_disk: here.dev === data.dev, synced: SYNCED.test(root), free_bytes: space.bavail * space.bsize };
}

/** Pasta de trabalho, já com manifesto: se a cópia parar no meio, a próxima sabe que pode apagar. */
export async function createTemporary(parent, source) {
  const dir = path.join(parent, randomUUID());
  await fs.mkdir(dir, { recursive: true });
  await writeManifest(dir, KIND.temporary, { source, created_at: createdNow() });
  return dir;
}

export async function cleanTemporary(parent, source) {
  for (const name of await fs.readdir(parent).catch(() => [])) {
    for (const kind of [KIND.temporary, KIND.backup, KIND.copy]) {
      if (await removeOwned(path.join(parent, name), kind, source)) break;
    }
  }
  await removeUnstarted(parent);
}

/** Todos os backups da pasta, do mais novo para o mais antigo. Os estragados vêm com manifest: null. */
export async function listBackups(root) {
  const { backups } = layout(root);
  const list = [];
  for (const id of await fs.readdir(backups)) {
    const dir = path.join(backups, id);
    const manifest = await readManifest(dir, KIND.backup).catch((error) => {
      if (error.code === 'BACKUP_CORRUPTED') return null;
      throw error;
    });
    list.push({ id, dir, manifest });
  }
  const order = (b) => b.manifest?.created_at ?? b.id;
  return list.sort((a, b) => (order(a) < order(b) ? 1 : -1));
}

export async function findBackup(root, id) {
  if (!isSafeName(id)) throw new ValidationError('Backup inválido');
  const dir = path.join(layout(root).backups, id);
  return { id, dir, manifest: await readManifest(dir, KIND.backup) };
}

/** Sai da lista de uma vez só (renomeia) e depois apaga com calma. */
async function discard(root, dir, kind, source) {
  const manifest = await readManifest(dir, kind).catch(() => null);
  if (manifest?.source !== source) return;
  const waiting = path.join(layout(root).temporary, randomUUID());
  await fs.rename(dir, waiting);
  await removeOwned(waiting, kind, source);
}

/**
 * Apaga os backups desta instalação além dos últimos "keep" e as cópias que nenhum backup usa mais.
 * Só chame com o backup novo (newest) completo e conferido: ele nunca é apagado.
 */
export async function rotate(root, { source, keep, newest }) {
  const own = (await listBackups(root)).filter((b) => b.manifest?.source === source && b.id !== newest);
  for (const { id, dir } of own.slice(Math.max(0, keep - 1))) {
    await discard(root, dir, KIND.backup, source);
    logger.info('Backup antigo apagado', { id });
  }
  await removeUnusedCopies(root, source);
}

export async function removeUnusedCopies(root, source) {
  const used = new Set((await listBackups(root)).flatMap((b) => b.manifest?.profiles.map((p) => p.copy) ?? []));
  const { copies } = layout(root);
  for (const name of await fs.readdir(copies)) {
    if (!used.has(name)) await discard(root, path.join(copies, name), KIND.copy, source);
  }
}

export const copyManifestFile = (dir) => path.join(dir, MANIFEST);
