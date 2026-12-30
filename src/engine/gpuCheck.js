import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { logger } from '../utils/logger.js';

const run = promisify(execFile);
const TIMEOUT_MS = 45000;
const MAKERS = [['intel', /intel/i], ['nvidia', /nvidia/i], ['amd', /amd|radeon/i]];

const PAGE = `<!doctype html><meta charset="utf-8"><script>
const limit = (promise) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, 10000, null))]).catch(() => null);
(async () => {
  const gl = new OffscreenCanvas(8, 8).getContext('webgl');
  gl?.getExtension('WEBGL_debug_renderer_info');
  const info = (await limit(navigator.gpu?.requestAdapter()))?.info;
  await fetch('/', { method: 'POST', body: JSON.stringify({
    renderer: gl?.getParameter(37446) ?? null,
    uniforms: gl?.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) ?? null,
    subgroups: info?.subgroupMinSize ? [info.subgroupMinSize, info.subgroupMaxSize] : null,
  }) });
})();
</script>`;

/**
 * Abre o motor sem janela, numa pasta descartável, e lê a placa verdadeira que ele usa.
 * A geração fica de fora: o Clearcote troca o texto dela mesmo com o disfarce desligado.
 */
export async function measureGpu({ executablePath, adapter, signal, timeoutMs = TIMEOUT_MS }) {
  let receive;
  const answer = new Promise((resolve) => { receive = resolve; });
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.writeHead(204).end();
    return receive(JSON.parse(Buffer.concat(chunks).toString()));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'placa-'));
  let child;
  let timer;
  try {
    child = spawn(executablePath, [
      '--headless=new', `--user-data-dir=${dir}`, '--no-first-run', '--disable-background-networking', '--disable-component-update',
      '--fingerprint=1', '--fingerprint-platform=windows', '--disable-gpu-string-spoof',
      ...(adapter ? [`--use-adapter-luid=${adapter}`] : []),
      `http://127.0.0.1:${server.address().port}/`,
    ], { stdio: 'ignore', windowsHide: true });
    const result = await Promise.race([
      answer,
      once(child, 'exit').then(() => { throw new Error('O navegador fechou antes de medir'); }),
      new Promise((_, reject) => {
        timer = setTimeout(reject, timeoutMs, new Error('O navegador não mediu a placa a tempo'));
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        if (signal?.aborted) reject(signal.reason);
      }),
    ]);
    return { ...result, maker: MAKERS.find(([, pattern]) => pattern.test(result.renderer ?? ''))?.[0] ?? null };
  } finally {
    clearTimeout(timer);
    // Sem janela não há a quem pedir para fechar, e nada aqui precisa ser salvo.
    if (child?.pid && child.exitCode === null) {
      const exited = once(child, 'exit');
      await run('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).catch(() => child.kill());
      await exited;
    }
    server.closeAllConnections();
    server.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}

/**
 * Confere, uma vez por PC e versão do motor, se a placa que desenha é a que o perfil declara. Roda depois
 * que o perfil abriu e nunca o atrapalha: uma diferença vai para o registro, onde o suporte a encontra.
 */
export class GpuCheck {
  #file;
  #measure;
  #abort = new AbortController();
  #running = Promise.resolve();

  constructor({ file, measure = measureGpu }) {
    this.#file = file;
    this.#measure = measure;
  }

  /** Volta logo. Pedidos seguidos entram em fila, e os repetidos acham a medida pronta. */
  request(options) {
    this.#running = this.#running.then(() => this.#check(options))
      .catch((error) => { if (!this.#abort.signal.aborted) logger.warn('Não foi possível medir a placa de vídeo', { reason: error.message }); });
    return this.#running;
  }

  async stop() {
    this.#abort.abort(new Error('O programa está fechando'));
    await this.#running;
  }

  async #check({ executablePath, version, maker, adapters }) {
    if (this.#abort.signal.aborted) return;
    // O número da placa muda a cada vez que o Windows liga: por isso fica fora da chave.
    const key = [version, maker, Object.keys(adapters).join('+')].join('|');
    const saved = await fs.readFile(this.#file, 'utf8').then(JSON.parse).catch(() => ({}));
    if (saved[key]) return;
    const measured = await this.#measure({ executablePath, adapter: adapters[maker], signal: this.#abort.signal });
    const entry = { ...measured, at: new Date().toISOString() };
    if (measured.maker === maker) logger.info('Placa de vídeo conferida', { declared: maker, ...measured });
    else logger.warn('O navegador desenha por uma placa diferente da declarada', { declared: maker, ...measured });
    await fs.mkdir(path.dirname(this.#file), { recursive: true });
    await fs.writeFile(this.#file, JSON.stringify({ ...saved, [key]: entry }, null, 2));
  }
}
