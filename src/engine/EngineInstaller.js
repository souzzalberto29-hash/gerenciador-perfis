import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { AppError, ConflictError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { FINGERPRINT_ENGINE } from './names.js';
import { RELEASE } from './release.js';
import { readEngineVersion } from './version.js';

const run = promisify(execFile);
const TEMP_PREFIX = 'baixando-';
const STALL_MS = 60000;

const system32 = (file) => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', file);
const isFile = (file) => fs.stat(file).then((stat) => stat.isFile(), () => false);
const remove = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

const failure = (message, code, cause) => new AppError(message, { status: 502, code, cause });

async function sha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/** Garante no disco o que foi extraído: sem isto, uma queda de energia deixaria arquivos vazios. */
async function flushFiles(dir) {
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const handle = await fs.open(path.join(entry.parentPath, entry.name), 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}

/** O antivírus pode segurar arquivos recém-criados por alguns segundos. */
async function renameWithRetry(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fs.rename(from, to);
    } catch (error) {
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      await sleep(500);
    }
  }
}

/** Mensagem para a tela. O detalhe técnico fica no log. */
function explain(error) {
  if (error instanceof AppError) return error.message;
  if (error.code === 'ENOSPC') return 'Faltou espaço no disco para baixar o navegador.';
  return 'Não foi possível baixar o navegador. Confira a internet e tente de novo.';
}

/**
 * Baixa o fingerprint-chromium para a pasta de dados. Tudo acontece numa pasta
 * temporária; a definitiva só aparece no fim, pronta, com um único rename.
 */
export class EngineInstaller {
  #dir;
  #release;
  #stallMs;
  #state = 'idle';
  #received = 0;
  #error = null;
  #abort = null;
  #running = null;

  constructor({ dir, release = RELEASE, stallMs = STALL_MS }) {
    this.#dir = path.resolve(dir);
    this.#release = release;
    this.#stallMs = stallMs;
  }

  get version() {
    return this.#release.version;
  }

  get #folder() {
    return path.join(this.#dir, `${FINGERPRINT_ENGINE}-${this.#release.version}`);
  }

  /** Caminho do chrome.exe, ou null se o navegador não está baixado. */
  async executablePath() {
    const exe = path.join(this.#folder, 'chrome.exe');
    // A dll é o navegador em si; um antivírus pode ter apagado só ela.
    return (await isFile(exe)) && (await isFile(path.join(this.#folder, 'chrome.dll'))) ? exe : null;
  }

  /** state: "idle" | "downloading" | "verifying" | "extracting" */
  async status() {
    return {
      version: this.#release.version,
      installed: (await this.executablePath()) !== null,
      state: this.#state,
      received_bytes: this.#received,
      total_bytes: this.#release.size,
      error: this.#error,
    };
  }

  /** Começa a baixar e volta logo: o andamento sai em status(). Repetir o pedido não baixa duas vezes. */
  async start() {
    if (process.platform !== 'win32') throw new ConflictError('Este navegador só funciona no Windows', 'ENGINE_UNSUPPORTED');
    if (!this.#running && !(await this.executablePath())) this.#begin();
    return this.status();
  }

  /** Apaga restos de um download interrompido pelo fim do programa. */
  async clean() {
    const names = await fs.readdir(this.#dir).catch(() => []);
    for (const name of names) if (name.startsWith(TEMP_PREFIX)) await remove(path.join(this.#dir, name));
  }

  /** Interrompe o download em andamento e espera a limpeza. */
  async stop() {
    this.#abort?.abort();
    await this.#running;
  }

  #begin() {
    if (this.#running) return; // outro pedido começou enquanto este olhava o disco
    this.#error = null;
    this.#received = 0;
    this.#state = 'downloading';
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    this.#running = this.#install(signal)
      .then(() => logger.info('Navegador baixado', { version: this.#release.version }))
      .catch((error) => {
        if (signal.aborted) return;
        this.#error = explain(error);
        logger.error('Falha ao baixar o navegador', error);
      })
      .finally(() => {
        this.#state = 'idle';
        this.#running = null;
      });
  }

  async #install(signal) {
    logger.info('Baixando navegador', { version: this.#release.version });
    await fs.mkdir(this.#dir, { recursive: true });
    await this.clean();
    const temp = await fs.mkdtemp(path.join(this.#dir, TEMP_PREFIX));
    try {
      const zip = path.join(temp, 'engine.zip');
      await this.#download(zip, signal);

      this.#state = 'verifying';
      if (await sha256(zip) !== this.#release.sha256) {
        throw failure('O arquivo baixado não é o original e foi apagado. Nada foi instalado.', 'ENGINE_HASH_MISMATCH');
      }
      signal.throwIfAborted();

      this.#state = 'extracting';
      const ready = await this.#extract(temp, signal);
      signal.throwIfAborted();
      await remove(this.#folder); // só existe aqui se estiver incompleta
      await renameWithRetry(ready, this.#folder);
    } finally {
      await remove(temp).catch((error) => logger.warn('Sobrou uma pasta temporária do navegador', { code: error.code }));
    }
  }

  async #download(file, signal) {
    const stalled = new AbortController();
    const timer = setTimeout(() => stalled.abort(), this.#stallMs);
    try {
      const response = await fetch(this.#release.url, { signal: AbortSignal.any([signal, stalled.signal]) });
      if (!response.ok) throw failure(`O GitHub respondeu com erro ${response.status}. Tente de novo mais tarde.`, 'ENGINE_DOWNLOAD_FAILED');
      const handle = await fs.open(file, 'wx');
      try {
        for await (const chunk of response.body) {
          timer.refresh();
          this.#received += chunk.length;
          if (this.#received > this.#release.size) {
            throw failure('O arquivo baixado é maior que o original e foi apagado. Nada foi instalado.', 'ENGINE_HASH_MISMATCH');
          }
          await handle.writeFile(chunk);
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (stalled.signal.aborted && !signal.aborted) {
        throw failure('O download parou no meio. Confira a internet e tente de novo.', 'ENGINE_DOWNLOAD_FAILED', error);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Extrai e confere. Devolve a pasta pronta para ativar. */
  async #extract(temp, signal) {
    const files = path.join(temp, 'files');
    await fs.mkdir(files);
    // O tar do Windows 10 em diante abre zip. Caminhos relativos: o nome do usuário pode ter acento.
    await run(system32('tar.exe'), ['-xf', 'engine.zip', '-C', 'files'], { cwd: temp, signal, windowsHide: true });

    const [name, ...others] = await fs.readdir(files);
    const ready = path.join(files, name ?? '');
    if (others.length || await readEngineVersion(path.join(ready, 'chrome.exe')) !== this.#release.version
      || !(await isFile(path.join(ready, 'chrome.exe'))) || !(await isFile(path.join(ready, 'chrome.dll')))) {
      throw failure('O navegador baixado veio incompleto e foi apagado. Tente de novo.', 'ENGINE_INCOMPLETE');
    }
    // Leitura para a sandbox do Windows, como faz o instalador do Chrome. O Chromium 161 não abre
    // páginas sem isto; o 158 abriu no teste, mas a pasta de dados do usuário não dá essa permissão.
    await run(system32('icacls.exe'), ['.', '/grant', '*S-1-15-2-1:(OI)(CI)(RX)', '*S-1-15-2-2:(OI)(CI)(RX)', '/T', '/Q'],
      { cwd: ready, signal, windowsHide: true });
    await flushFiles(ready);
    return ready;
  }
}
