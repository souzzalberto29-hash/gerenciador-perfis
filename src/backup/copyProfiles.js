import fs from 'node:fs/promises';
import path from 'node:path';
import { isLocked } from '../engine/nativeProcess.js';
import { logger } from '../utils/logger.js';
import { assertDestination, copyManifestFile, createTemporary, layout } from './destination.js';
import { Interrupted, noSpace } from './errors.js';
import { checkFiles, copyFiles, listFiles } from './files.js';
import { KIND, readManifest, sha256, writeManifest } from './manifest.js';
import { resolveInside } from './safePath.js';

export const FILES_DIR = 'arquivos';
/** Folga no destino: encher um disco até o fim trava o Windows. */
export const SPACE_MARGIN = 200 * 1024 * 1024;
/** Uma cópia que não muda é relida por inteiro mais ou menos uma vez por semana. */
const FULL_CHECK_SHARE = 7;
const FULL_CHECK_AFTER_MS = 20 * 60 * 60 * 1000;

export const stampOf = (date) => date.toISOString().replace(/[:.]/g, '-');
export const totalSize = (files) => files.reduce((sum, file) => sum + file.size, 0);

export async function assertSpace(dir, bytes) {
  const { bavail, bsize } = await fs.statfs(dir);
  if (bavail * bsize < bytes + SPACE_MARGIN) throw noSpace();
}

const sameFiles = (now, before) => now.length === before.length
  && now.every((f, i) => f.path === before[i].path && f.size === before[i].size && f.mtime === before[i].mtime);

/** Copia as pastas dos perfis para o destino. Cada cópia fica numa pasta que nunca mais muda. */
export class ProfileCopier {
  #root;
  #profilesDir;
  #source;
  #locks;
  #signal;
  #names;
  #dates;
  #dueForCheck;
  written = 0;

  /** @param {{ profiles: object[] }} previous manifesto do último backup, se houver */
  static async create({ root, profilesDir, source, locks, signal, previous }) {
    const copier = new ProfileCopier();
    copier.#root = root;
    copier.#profilesDir = profilesDir;
    copier.#source = source;
    copier.#locks = locks;
    copier.#signal = signal;
    copier.#names = (await fs.readdir(layout(root).copies)).sort().reverse(); // a data está no nome: a mais nova vem antes
    copier.#dates = new Map((previous?.profiles ?? []).map((p) => [p.copy, p.copied_at]));
    copier.#dueForCheck = await copier.#oldestChecked();
    return copier;
  }

  /** Devolve a entrada do perfil no manifesto. Se não deu para copiar agora, vale a cópia anterior. */
  async copy({ id, name, number, userDataDir }) {
    const entry = { id, name, number };
    const last = await this.#lastCopy(id);
    const lock = this.#locks.startCopy(id);
    if (!lock) return { ...entry, ...await this.#keepLast(last), status: 'open' };
    try {
      const signal = AbortSignal.any([this.#signal, lock.signal]);
      const from = resolveInside(this.#profilesDir, userDataDir);
      if (await isLocked(from)) return { ...entry, ...await this.#keepLast(last), status: 'open' };
      const done = await this.#copyFolder(id, from, last, signal);
      return { ...entry, ...done, status: 'ok' };
    } catch (error) {
      if (this.#signal.aborted) throw error;
      if (error instanceof Interrupted) return { ...entry, ...await this.#keepLast(last), status: 'open' };
      if (error.code === 'ENOSPC') throw noSpace(error);
      if (error.code === 'BACKUP_NO_SPACE') throw error;
      await assertDestination(this.#root); // o HD pode ter sido desligado
      logger.error(`Não foi possível copiar o perfil ${id}`, error);
      return { ...entry, ...await this.#keepLast(last), status: 'failed' };
    } finally {
      lock.release();
    }
  }

  async #copyFolder(id, from, last, signal) {
    const files = await listFiles(from, signal);
    const now = new Date();
    if (last && sameFiles(files, last.files)) {
      const full = this.#dueForCheck.has(last.name);
      const intact = await checkFiles(last.root, last.files, { full, signal }).then(() => true, (error) => {
        if (error.code === 'BACKUP_CORRUPTED') return false;
        throw error;
      });
      if (intact) {
        if (full) await fs.utimes(copyManifestFile(last.dir), now, now);
        return { copy: last.name, copy_sha256: last.hash, bytes: totalSize(files), copied_at: now.toISOString() };
      }
      logger.warn('A cópia guardada estava danificada e foi refeita', { id });
    }

    const { copies, temporary } = layout(this.#root);
    const before = new Map((last?.files ?? []).map((f) => [f.path, f]));
    const changed = files.filter((f) => before.get(f.path)?.size !== f.size || before.get(f.path)?.mtime !== f.mtime);
    await assertSpace(this.#root, totalSize(changed));
    const work = await createTemporary(temporary, this.#source);
    const copied = await copyFiles({ from, to: path.join(work, FILES_DIR), files, previous: last, signal });
    if (await isLocked(from)) throw new Interrupted(); // aberto por fora do programa durante a cópia
    const created = now.toISOString();
    const hash = await writeManifest(work, KIND.copy, { source: this.#source, created_at: created, profile_id: id, files: copied.files });
    const name = `${id}_${stampOf(now)}`;
    await fs.rename(work, path.join(copies, name));
    this.written += copied.written;
    return { copy: name, copy_sha256: hash, bytes: totalSize(copied.files), copied_at: created };
  }

  /** A cópia mais nova deste perfil que ainda tem manifesto bom. Vale também a de um backup que caiu no meio. */
  async #lastCopy(id) {
    for (const name of this.#names) {
      if (!name.startsWith(`${id}_`)) continue;
      const dir = path.join(layout(this.#root).copies, name);
      const manifest = await readManifest(dir, KIND.copy).catch(() => null);
      if (manifest?.source !== this.#source || manifest.profile_id !== id) continue;
      return {
        name, dir, root: path.join(dir, FILES_DIR), files: manifest.files, created: manifest.created_at,
        hash: sha256(await fs.readFile(copyManifestFile(dir))),
      };
    }
    return null;
  }

  async #keepLast(last) {
    const none = { copy: null, bytes: 0, copied_at: null };
    if (!last || !await checkFiles(last.root, last.files).then(() => true, () => false)) return none;
    return { copy: last.name, copy_sha256: last.hash, bytes: totalSize(last.files), copied_at: this.#dates.get(last.name) ?? last.created };
  }

  /** Cópias há mais tempo sem releitura completa. A data do manifesto marca a última. */
  async #oldestChecked() {
    const checked = [];
    for (const name of this.#names) {
      const stat = await fs.stat(copyManifestFile(path.join(layout(this.#root).copies, name))).catch(() => null);
      if (stat) checked.push({ name, at: stat.mtimeMs });
    }
    checked.sort((a, b) => a.at - b.at);
    return new Set(checked.slice(0, Math.ceil(checked.length / FULL_CHECK_SHARE))
      .filter(({ at }) => at < Date.now() - FULL_CHECK_AFTER_MS).map(({ name }) => name));
  }
}
