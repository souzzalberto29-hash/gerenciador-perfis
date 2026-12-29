import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { BrowserLauncher } from '../src/core/BrowserLauncher.js';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { createEngine } from '../src/engine/index.js';
import { acceptLanguages, clearcoteArgs } from '../src/engine/ManualEngine.js';
import { openLocalProxy } from '../src/engine/localProxy.js';
import { seedFromProfileId } from '../src/engine/seed.js';
import { AppError } from '../src/utils/errors.js';

test('semente: fixa por perfil, diferente entre perfis, cabe em 32 bits', () => {
  assert.equal(seedFromProfileId('a'), seedFromProfileId('a'));
  const seeds = Array.from({ length: 500 }, (_, i) => seedFromProfileId(`perfil-${i}`));
  assert.equal(new Set(seeds).size, 500);
  assert.ok(seeds.every((s) => Number.isInteger(s) && s > 0 && s <= 0x7fffffff));
});

test('opções do motor: idioma e fuso do perfil, nunca automação nem outro sistema', async () => {
  assert.equal(acceptLanguages('pt-BR'), 'pt-BR,pt,en-US,en');
  assert.equal(acceptLanguages('en-US'), 'en-US,en');
  const profile = { id: 'x', seed: 42, fingerprint_config: buildFingerprint({ timezoneId: 'Asia/Tokyo' }) };
  const pc = { maker: 'intel', laptop: true, scale: 1, screen: { width: 1920, height: 1080 }, taskbar: 48 };
  const args = await clearcoteArgs(profile, { language: 'fr-FR', pc });
  assert.ok(args.includes('--fingerprint=42'));
  assert.ok(args.includes('--timezone=Asia/Tokyo'));
  assert.ok(args.includes('--accept-lang=fr-FR,fr,en-US,en'));
  assert.ok(args.includes('--fingerprint-platform=windows'));
  assert.ok(!args.some((a) => /automation|remote-debugging|user-agent|mac/i.test(a)));
});

test('createEngine recusa motor desconhecido e motor manual sem caminho', () => {
  assert.throws(() => createEngine({ name: 'outro' }), /desconhecido/);
  assert.throws(() => createEngine({ name: 'clearcote' }), /caminho/);
});

test('launcher: modo manual não tem contexto e libera a vaga quando o navegador fecha sozinho', async () => {
  let finish;
  const closed = new Promise((resolve) => { finish = resolve; });
  const engine = { name: 'falso', launch: async () => ({ context: null, closed, close: async () => ({ clean: true }) }) };
  const launcher = new BrowserLauncher({ engine });
  await launcher.open({ id: 'p', name: 'p', proxy: null });
  assert.throws(() => launcher.getContext('p'), { code: 'NO_AUTOMATION' });
  finish();
  await new Promise(setImmediate);
  assert.equal(launcher.isOpen('p'), false);
});

test('launcher: o motivo que o motor já explicou chega a quem pediu', async () => {
  const engine = { name: 'falso', launch: async () => { throw new AppError('Não foi possível ler este PC', { status: 503, code: 'PC_UNREADABLE' }); } };
  const launcher = new BrowserLauncher({ engine });
  await assert.rejects(launcher.open({ id: 'p', name: 'p', proxy: null }), { code: 'PC_UNREADABLE', status: 503 });
  assert.equal(launcher.isOpen('p'), false);
});

test('ponte local: envia a senha ao proxy HTTP sem expor no endereço', async (t) => {
  const seen = [];
  const proxy = http.createServer((req, res) => {
    seen.push(Buffer.from((req.headers['proxy-authorization'] ?? ' ').split(' ')[1], 'base64').toString());
    res.end('ok');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });

  const bridge = await openLocalProxy({ server: `http://127.0.0.1:${proxy.address().port}`, username: 'maria', password: 'se:n@h/a%' });
  t.after(() => bridge.close());
  assert.doesNotMatch(bridge.server, /maria|se:n/);
  const { hostname, port } = new URL(bridge.server);
  const body = await new Promise((resolve, reject) => {
    http.get({ host: hostname, port, path: 'http://site.teste/', headers: { host: 'site.teste' } }, async (res) => {
      let text = '';
      for await (const chunk of res) text += chunk;
      resolve(text);
    }).on('error', reject);
  });
  assert.equal(body, 'ok');
  assert.deepEqual(seen, ['maria:se:n@h/a%']);
});
