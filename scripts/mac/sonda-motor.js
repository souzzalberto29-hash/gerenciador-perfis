/**
 * Investigação da versão para Mac: abre o motor num Mac e anota o que ele faz. Não faz parte do programa.
 * O motor gratuito 150 serve só para este teste interno, nunca para vender.
 *
 *   node scripts/mac/sonda-motor.js <caminho do executável dentro do Chromium.app>
 */
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const [executablePath] = process.argv.slice(2);

const PAGE = `<!doctype html><meta charset="utf-8"><title>sonda</title><body>sonda<script>
const limit = (p) => Promise.race([p, new Promise((r) => setTimeout(r, 8000, null))]).catch((e) => String(e));
(async () => {
  const gl = document.createElement('canvas').getContext('webgl');
  gl?.getExtension('WEBGL_debug_renderer_info');
  const adapter = await limit(navigator.gpu?.requestAdapter());
  const ctx = document.createElement('canvas').getContext('2d');
  const width = (font) => { ctx.font = '40px ' + font; return ctx.measureText('mmmmmmmmmmlli').width; };
  const has = (name) => width('"' + name + '", monospace') !== width('monospace') || width('"' + name + '", serif') !== width('serif');
  const high = await limit(navigator.userAgentData?.getHighEntropyValues(['platformVersion', 'architecture', 'fullVersionList']));
  await fetch('/', { method: 'POST', body: JSON.stringify({
    ua: navigator.userAgent, platform: navigator.platform, high, webdriver: navigator.webdriver,
    threads: navigator.hardwareConcurrency, memory: navigator.deviceMemory,
    screen: [screen.width, screen.height, screen.availWidth, screen.availHeight, devicePixelRatio],
    vendor: gl?.getParameter(37445) ?? null, renderer: gl?.getParameter(37446) ?? null,
    webgpu: adapter?.info ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture } : null,
    fonts: ['Segoe UI', 'Calibri', 'Consolas', 'Helvetica Neue', 'Menlo', 'Monaco'].filter(has),
  }) });
})();
</script>`;

/** Abre uma vez, mede, pede para fechar com SIGTERM e espera. */
async function visit({ dir, args = [], shot }) {
  let receive;
  let cookie;
  const answer = new Promise((resolve) => { receive = resolve; });
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') {
      if (req.url === '/') cookie = req.headers.cookie ?? null;
      return res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'sonda=ok; Max-Age=86400' }).end(PAGE);
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.writeHead(204).end();
    return receive(JSON.parse(Buffer.concat(chunks).toString()));
  });
  // Porta fixa: o cookie é do endereço, e a segunda visita precisa encontrá-lo.
  server.listen(47123, '127.0.0.1');
  await once(server, 'listening');
  const started = Date.now();
  const child = spawn(executablePath, [
    `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-background-mode', ...args,
    'http://127.0.0.1:47123/',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (data) => { errors = (errors + data).slice(-1500); });
  const exited = once(child, 'exit');
  const page = await Promise.race([answer, sleep(40000, null), exited.then(() => null)]);
  const result = { page, cookie, answeredMs: Date.now() - started };
  if (shot) await run('screencapture', ['-x', shot]).catch((error) => { result.screenshot = error.message; });
  result.files = (await fs.readdir(dir).catch(() => [])).filter((name) => /^(Singleton|lockfile)/.test(name));
  const asked = Date.now();
  child.kill('SIGTERM');
  const clean = await Promise.race([exited.then(() => true), sleep(15000, false)]);
  if (!clean) {
    child.kill('SIGKILL');
    await exited;
  }
  Object.assign(result, { closedAlone: clean, closeMs: Date.now() - asked, exitCode: child.exitCode, signal: child.signalCode });
  if (!page) result.errors = errors;
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
  return result;
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sonda-'));
await fs.mkdir('sonda', { recursive: true });
const report = { mac: os.release(), arch: process.arch, cpu: os.cpus()[0]?.model };
const save = () => fs.writeFile('sonda/motor.json', JSON.stringify(report, null, 2));
for (const [name, args, shot] of [
  ['semDisfarce', [], null],
  ['comoMac', ['--fingerprint=12345', '--fingerprint-platform=macos', '--fingerprint-brand=Chrome'], 'sonda/motor-mac.png'],
  ['comoWindows', ['--fingerprint=12345', '--fingerprint-platform=windows', '--fingerprint-brand=Chrome'], null],
]) {
  const dir = path.join(root, name);
  report[name] = { primeira: await visit({ dir, args, shot }) };
  await save();
  // A mesma pasta outra vez: o cookie gravado antes de fechar precisa voltar.
  if (name === 'comoMac') report[name].segunda = await visit({ dir, args });
  await save();
}
console.log(JSON.stringify(report, null, 2));
