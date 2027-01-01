/**
 * Modo manual com navegador de verdade. Abre janelas, então só roda com HEADED=1:
 *   HEADED=1 MOTOR_PATH=.../chrome.exe node --test test/engine.manual.test.js
 *
 * MOTOR_ANTERIOR=.../chrome.exe testa também a troca de versão: o perfil nasce nele e abre no MOTOR_PATH.
 * CHROMIUM_PATH testa também um Chromium comum. Não serve o da pasta do Playwright: ela
 * não dá permissão à sandbox do Windows, e sem automação a sandbox fica ligada.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { createEngine } from '../src/engine/index.js';
import { startLab } from '../src/engine/lab/server.js';

const skip = process.env.HEADED !== '1' || process.platform !== 'win32';
const engines = [
  { name: 'chromium-manual', executablePath: process.env.CHROMIUM_PATH },
  { name: 'clearcote', executablePath: process.env.MOTOR_PATH },
].filter((e) => e.executablePath && (!process.env.ONLY || process.env.ONLY === e.name));

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'manual-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));
  return dir;
}

const profileIn = (dir) => ({ id: 'perfil-teste', seed: 1001, name: 'T', userDataDir: dir, fingerprint_config: buildFingerprint() });

/** Abre o laboratório, espera a medição e fecha logo em seguida. */
async function visit(engine, dir, { port, proxy } = {}) {
  const lab = await startLab({ id: 'login', port });
  let session;
  try {
    session = await engine.launch(profileIn(dir), { url: lab.url, proxy });
    const report = await lab.result();
    return { report, port: lab.port, close: await session.close() };
  } finally {
    await session?.close();
    lab.close();
  }
}

for (const options of engines) {
  test(`${options.name}: sem automação, login sobrevive ao fechar logo após entrar`, { skip }, async (t) => {
    const engine = createEngine({ ...options, language: 'pt-BR' });
    const dir = await tempDir(t);
    const first = await visit(engine, dir);
    assert.equal(first.report.page.webdriver, false);
    assert.equal(first.report.only.cookie, '');
    assert.equal(first.close.clean, true);
    // Prova que o laboratório enxerga o WebRTC. Os pacotes não servem: o Chromium 161
    // sem automação não os envia para a própria máquina, mesmo com o WebRTC ligado.
    assert.ok(first.report.only.webrtc.length > 0, 'sem proxy, o WebRTC precisa funcionar');
    const second = await visit(engine, dir, { port: first.port });
    assert.match(second.report.only.cookie, /lab=login/);
    assert.equal(second.report.only.stored, 'login');
    assert.equal(second.report.page.canvas, first.report.page.canvas);
    const { canvas, page } = first.report.only.textWidths;
    assert.ok(Math.abs(canvas - page) < 1, `texto mede ${canvas} no canvas e ${page} na página`);
    assert.equal(first.report.page.canvasTampered, 0);
  });

  test(`${options.name}: as abas voltam ao abrir de novo`, { skip }, async (t) => {
    const hits = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url);
      res.setHeader('cache-control', 'no-store');
      res.end(`<title>${req.url}</title>`);
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const waitFor = async (paths) => {
      for (const limit = Date.now() + 15000; !paths.every((p) => hits.includes(p)); await sleep(200)) {
        assert.ok(Date.now() < limit, `esperava ${paths}, vieram ${hits}`);
      }
    };
    const engine = createEngine(options);
    const profile = profileIn(await tempDir(t));
    const site = `http://127.0.0.1:${server.address().port}`;
    let session = await engine.launch(profile, { url: `${site}/a` });
    try {
      await waitFor(['/a']);
      // Com o perfil já aberto, chamar o navegador de novo só abre mais uma aba nele.
      execFileSync(options.executablePath, [`--user-data-dir=${profile.userDataDir}`, `${site}/b`], { timeout: 15000 });
      await waitFor(['/b']);
      await sleep(3000); // o Chromium grava a sessão a cada poucos segundos
      assert.equal((await session.close()).clean, true);
      hits.length = 0;
      session = await engine.launch(profile);
      await waitFor(['/a', '/b']);
    } finally {
      await session.close();
    }
  });

  test(`${options.name}: WebRTC não sai por fora do proxy`, { skip }, async (t) => {
    // Endereços 127.0.0.1 não passam pelo proxy: a página abre e só o WebRTC é posto à prova.
    const { report } = await visit(createEngine(options), await tempDir(t), { proxy: { server: 'http://127.0.0.1:9' } });
    assert.equal(report.stunPackets, 0);
    assert.deepEqual(report.only.webrtc, []);
  });

  test(`${options.name}: proxy com senha pela ponte, sem senha na linha de comando`, { skip }, async (t) => {
    const seen = [];
    const server = http.createServer((req, res) => {
      seen.push({ url: req.url, auth: Buffer.from((req.headers['proxy-authorization'] ?? ' ').split(' ')[1], 'base64').toString() });
      res.end('<title>ok</title>');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const proxy = { server: `http://127.0.0.1:${server.address().port}`, username: 'maria', password: 'segredo123' };
    const session = await createEngine(options).launch(profileIn(await tempDir(t)), { proxy, url: 'http://site.teste/' });
    try {
      const deadline = Date.now() + 20000;
      while (!seen.some((r) => r.url === 'http://site.teste/') && Date.now() < deadline) await sleep(100);
      assert.equal(seen.find((r) => r.url === 'http://site.teste/')?.auth, 'maria:segredo123');
      const commandLine = execFileSync('powershell', ['-NoProfile', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${session.pid}").CommandLine`], { encoding: 'utf8' });
      assert.match(commandLine, /--proxy-server=http:\/\/127\.0\.0\.1/);
      assert.doesNotMatch(commandLine, /segredo123|maria|enable-automation|remote-debugging/);
    } finally {
      await session.close();
    }
  });

  test(`${options.name}: a mesma pasta não abre duas vezes`, { skip }, async (t) => {
    const engine = createEngine(options);
    const profile = profileIn(await tempDir(t));
    const session = await engine.launch(profile, { url: 'about:blank' });
    try {
      await assert.rejects(engine.launch(profile), /em uso/);
    } finally {
      await session.close();
    }
  });
}

const { MOTOR_ANTERIOR: previous, MOTOR_PATH: current } = process.env;
test('troca de versão: o perfil do motor anterior abre no novo com login, abas e identidade', { skip: skip || !previous || !current }, async (t) => {
  const engineAt = (executablePath) => createEngine({ name: 'clearcote', executablePath, language: 'pt-BR' });
  const dir = await tempDir(t);
  const before = await visit(engineAt(previous), dir);
  assert.equal(before.close.clean, true);

  // Mesma porta, sem pedir endereço: a aba e o login só aparecem se vieram da pasta do perfil.
  const lab = await startLab({ id: 'login', port: before.port });
  let session;
  try {
    session = await engineAt(current).launch(profileIn(dir));
    const after = await lab.result();
    assert.notEqual(after.page.userAgent, before.report.page.userAgent);
    assert.match(after.only.cookie, /lab=login/);
    assert.equal(after.only.stored, 'login');
    const identity = ({ page, only }) => [page.canvas, page.canvasTampered, page.webgl, page.hardwareConcurrency, page.deviceMemory, only.audio, only.fonts];
    assert.deepEqual(identity(after), identity(before.report));
    assert.equal((await session.close()).clean, true);
  } finally {
    await session?.close();
    lab.close();
  }
  // Voltar atrás é recusado com o motivo, em vez de travar.
  await assert.rejects(engineAt(previous).launch(profileIn(dir)), { code: 'PROFILE_FROM_NEWER_BROWSER' });
});
