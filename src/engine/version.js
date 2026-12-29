import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { ConflictError } from '../utils/errors.js';

const major = (version) => Number(version.split('.')[0]);

/** Ao lado do chrome.exe há "158.0.8127.107.manifest" (zip) ou a pasta "159.0.8154.113" (instalado). */
export async function readEngineVersion(executablePath) {
  const names = await fs.readdir(path.dirname(executablePath)).catch(() => []);
  const versions = names.map((name) => /^(\d+\.\d+\.\d+\.\d+)(\.manifest)?$/.exec(name)?.[1]).filter(Boolean);
  return versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
}

/** Versão do Chromium que vem no programa, lida do Playwright instalado. Não abre nada nem usa a internet. */
export async function readProgramVersion() {
  try {
    const folder = path.dirname(createRequire(import.meta.url).resolve('playwright-core/package.json'));
    const { browsers } = JSON.parse(await fs.readFile(path.join(folder, 'browsers.json'), 'utf8'));
    return browsers.find(({ name }) => name === 'chromium')?.browserVersion ?? null;
  } catch {
    return null; // sem a versão, só não há o aviso de atraso
  }
}

/**
 * Versões principais de diferença para avisar que o motor está muito atrasado. O Chromium do
 * programa sai à frente do Chrome, e o motor demora: 3 de diferença, como hoje, é o normal.
 */
export const OUTDATED_MAJORS = 6;

export function isOutdated(version, programVersion) {
  return Boolean(version && programVersion) && major(programVersion) - major(version) >= OUTDATED_MAJORS;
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
