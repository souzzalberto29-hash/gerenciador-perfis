import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const READY_TIMEOUT_MS = 20000;
const CLOSE_TIMEOUT_MS = 15000;

const hasExited = (child) => child.exitCode !== null || child.signalCode !== null;

/** O navegador mantém este arquivo aberto, negando escrita a outros, enquanto usa a pasta do perfil. */
async function isLocked(userDataDir) {
  try {
    await (await fs.open(path.join(userDataDir, 'lockfile'), 'r+')).close();
    return false;
  } catch (error) {
    return error.code === 'EBUSY' || error.code === 'EPERM' || error.code === 'EACCES';
  }
}

/**
 * Abre o navegador como um programa comum: sem Playwright, sem porta de
 * depuração e sem --enable-automation. Só Windows, que é onde o aplicativo roda.
 */
export async function openNative({ executablePath, userDataDir, args = [], url }) {
  if (process.platform !== 'win32') throw new Error('O modo manual só funciona no Windows');
  await fs.mkdir(userDataDir, { recursive: true });
  if (await isLocked(userDataDir)) throw new Error('A pasta do perfil está em uso por outro navegador');

  const child = spawn(executablePath, [
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode', // fechar a última janela encerra o navegador
    ...args,
    ...(url ? [url] : []),
  ], { stdio: 'ignore', windowsHide: false });
  await once(child, 'spawn'); // rejeita se o executável não existir
  const exited = once(child, 'exit');

  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (!(await isLocked(userDataDir))) {
    if (hasExited(child)) throw new Error(`O navegador encerrou ao abrir (código ${child.exitCode})`);
    if (Date.now() > deadline) {
      child.kill();
      throw new Error('O navegador não ficou pronto a tempo');
    }
    await sleep(100);
  }

  return {
    pid: child.pid,
    exited,
    /**
     * Pede às janelas que fechem, como clicar no X. Assim o navegador grava
     * cookies e sessão. Só força se ele não obedecer; nesse caso devolve clean: false.
     */
    async close({ timeoutMs = CLOSE_TIMEOUT_MS } = {}) {
      const limit = Date.now() + timeoutMs;
      while (!hasExited(child) && Date.now() < limit) {
        // Falha enquanto a janela ainda não existe: por isso repete.
        await run('taskkill', ['/PID', String(child.pid)]).catch(() => {});
        await Promise.race([exited, sleep(1000)]);
      }
      if (hasExited(child)) return { clean: child.exitCode === 0 };
      await run('taskkill', ['/PID', String(child.pid), '/T', '/F']).catch(() => {});
      await exited;
      return { clean: false };
    },
  };
}
