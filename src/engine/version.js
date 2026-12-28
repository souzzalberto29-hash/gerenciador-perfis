import fs from 'node:fs/promises';
import path from 'node:path';
import { ConflictError } from '../utils/errors.js';

const major = (version) => Number(version.split('.')[0]);

/** Ao lado do chrome.exe há "158.0.8127.107.manifest" (zip) ou a pasta "159.0.8154.113" (instalado). */
export async function readEngineVersion(executablePath) {
  const names = await fs.readdir(path.dirname(executablePath)).catch(() => []);
  const versions = names.map((name) => /^(\d+\.\d+\.\d+\.\d+)(\.manifest)?$/.exec(name)?.[1]).filter(Boolean);
  return versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
}

/**
 * O Chromium trava ao abrir uma pasta já usada por uma versão mais nova que ele.
 * Melhor recusar antes, com o motivo: os dados continuam intactos.
 */
export async function assertNotNewer(userDataDir, version) {
  const last = (await fs.readFile(path.join(userDataDir, 'Last Version'), 'utf8').catch(() => '')).trim();
  if (!last || !version || major(last) <= major(version)) return;
  throw new ConflictError(
    `Este perfil já foi usado num navegador mais novo (${major(last)}) e não abre no motor atual (${major(version)}). `
      + 'Use o motor anterior ou crie um perfil novo.',
    'PROFILE_FROM_NEWER_BROWSER',
  );
}
