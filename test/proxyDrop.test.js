/**
 * O proxy cai com o perfil aberto: a página dá erro e o navegador não tenta sair direto.
 * Quem confere é o netstat, não o navegador. O fingerprint-chromium abre janela: HEADED=1 e MOTOR_PATH.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { createEngine } from '../src/engine/index.js';
import { browserProcesses, parseNetstat, watchConnections } from '../src/engine/lab/connections.js';
import { startRelay } from '../src/engine/lab/relay.js';
import { startRemoteLab } from '../src/engine/lab/remote.js';
import { parseProxy } from '../src/utils/proxy.js';
import { startFakeProxy } from './fakeProxies.js';

/** Endereço reservado, que não existe: só o proxy falso responde por ele. */
const SITE = 'http://198.51.100.7/';
const windows = process.platform === 'win32';
const engines = [
  { options: { name: 'playwright', headless: true }, skip: !windows },
  { options: { name: 'fingerprint-chromium', executablePath: process.env.MOTOR_PATH }, skip: !windows || process.env.HEADED !== '1' || !process.env.MOTOR_PATH },
];

/** Abre o navegador e devolve como pedir o site e a lista de processos dele. */
async function openBrowser(t, options, proxy) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'queda-'));
  const lab = await startRemoteLab();
  let session;
  // Um gancho só: o Node roda os ganchos na ordem de criação, e a pasta só sai depois do navegador.
  t.after(async () => {
    await session?.close();
    lab.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const profile = { id: 'queda', seed: 1001, name: 'Q', userDataDir: dir, fingerprint_config: buildFingerprint() };
  session = await createEngine({ ...options, language: 'pt-BR' }).launch(profile, { url: lab.url, proxy });
  const page = session.context?.pages()[0];
  return {
    pids: new Set((await browserProcesses(dir)).map((p) => p.ProcessId)),
    async visit() {
      // Sem HTTPS, a ponte local responde uma página de erro 5xx no lugar do site.
      if (page) return page.goto(SITE, { timeout: 5000 }).then((response) => response.ok(), () => false);
      // O proxy falso não libera a leitura (CORS): quem conta as visitas é ele.
      await lab.ask('touch', [[SITE], 5000]);
      return null;
    },
  };
}

for (const { options, skip } of engines) {
  for (const type of ['http', 'socks5']) {
    test(`${options.name}: proxy ${type} cai e nada sai direto`, { skip, timeout: 60000 }, async (t) => {
      const fake = await startFakeProxy(t, { type, username: 'maria', password: 'segredo123' });
      const relay = await startRelay({ host: '127.0.0.1', port: fake.port });
      t.after(() => relay.cut());
      const { pids, visit } = await openBrowser(t, options, parseProxy(fake.text.replace(String(fake.port), String(relay.port))));
      const watcher = watchConnections(200);
      t.after(() => watcher.stop());

      assert.notEqual(await visit(), false);
      const before = fake.requests.length;
      assert.ok(before > 0, 'com o proxy no ar, o site é pedido a ele');
      await relay.cut();
      assert.notEqual(await visit(), true);
      await sleep(500); // uma última olhada do vigia
      assert.equal(fake.requests.length, before);
      assert.ok(pids.size > 0);
      assert.deepEqual(watcher.remotes(pids), []);
    });
  }

  test(`${options.name}: sem proxy, o vigia enxerga a saída direta`, { skip, timeout: 60000 }, async (t) => {
    const { pids, visit } = await openBrowser(t, options);
    const watcher = watchConnections(200);
    t.after(() => watcher.stop());
    await visit();
    assert.ok(watcher.remotes(pids).includes('198.51.100.7:80'));
  });
}

test('parseNetstat: só TCP com destino fora desta máquina', () => {
  const text = [
    '  Proto  Endereço local         Endereço externo       Estado          PID',
    '  TCP    127.0.0.1:5000         127.0.0.1:6000         ESTABLISHED     10',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       11',
    '  TCP    192.0.2.5:5001         198.51.100.7:443       SYN_SENT        12',
    '  TCP    [2001:db8::5]:5002     [2001:db8::1]:80       SYN_SENT        12',
    '  UDP    0.0.0.0:5353           *:*                                    12',
  ].join('\r\n');
  assert.deepEqual(parseNetstat(text), [
    { pid: 12, remote: '198.51.100.7:443' }, { pid: 12, remote: '[2001:db8::1]:80' },
  ]);
});
