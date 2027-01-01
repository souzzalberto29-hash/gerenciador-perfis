import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { editDatabase, FRANCE, GERMANY, setRegion } from './autoRegion.js';
import { FAKE_LOOKUP, startFakeProxy } from './fakeProxies.js';
import { startTestBackend } from './helpers.js';

/** Backend com navegador de mentira: guarda as opções com que cada perfil abriria. */
async function start(t, overrides) {
  t.mock.method(console, 'error', () => {});
  const launched = [];
  t.mock.method(chromium, 'launchPersistentContext', async (dir, options) => {
    launched.push(options);
    const context = new EventEmitter();
    context.pages = () => [];
    context.browser = () => null;
    context.close = async () => { context.emit('close'); };
    return context;
  });
  const backend = await startTestBackend(t, { ipLookupUrl: FAKE_LOOKUP, proxyTimeoutMs: 1500, defaultLanguage: 'pt-BR', ...overrides });
  const create = async (name, proxy, region) => {
    const profile = await backend.profileManager.createProfile(name, proxy);
    setRegion(backend.dir, profile.id, region);
    return profile;
  };
  const open = async (id, body) => {
    const res = await backend.api('POST', `/profiles/${id}/open`, body);
    return res.body.error?.code ?? res.body.status;
  };
  const close = (id) => backend.api('POST', `/profiles/${id}/close`);
  const age = (hours) => editDatabase(backend.dir, (db) => db.prepare('UPDATE proxies SET last_success_at = ?').run(new Date(Date.now() - hours * 3600000).toISOString()));
  return { ...backend, launched, create, open, close, age };
}

test('abre com o fuso e o idioma do proxy, e testa de novo a cada abertura', async (t) => {
  const fake = await startFakeProxy(t, GERMANY);
  const { launched, create, open, close } = await start(t);
  const { id } = await create('A', fake.text);
  assert.equal(await open(id), 'open');
  assert.deepEqual([launched[0].timezoneId, launched[0].locale], ['Europe/Berlin', 'de-DE']);
  assert.equal(launched[0].proxy.server, `http://127.0.0.1:${fake.port}`);
  await close(id);
  assert.equal(await open(id), 'open');
  assert.equal(fake.hits, 2);
  await close(id);

  fake.hang = true; // caiu logo depois de um teste bom
  assert.equal(await open(id), 'PROXY_FAILED');
  assert.equal(launched.length, 2);
});

test('com tudo à mão o proxy também é testado; sem proxy não há o que testar', async (t) => {
  const { launched, create, open } = await start(t);
  const free = await create('Livre', null);
  assert.equal(await open(free.id), 'open');
  assert.deepEqual([launched[0].timezoneId, launched[0].locale], [undefined, 'pt-BR']);
  const byHand = { timezoneId: 'Asia/Tokyo', locale: 'ja-JP' };
  const dead = await create('Morto', '127.0.0.1:9', byHand);
  assert.equal(await open(dead.id), 'PROXY_FAILED');
  assert.equal(launched.length, 1);
  const fake = await startFakeProxy(t, GERMANY);
  fake.status = 429; // o serviço falhou, mas o fuso não depende dele
  const manual = await create('Manual', fake.text, byHand);
  assert.equal(await open(manual.id), 'open');
  assert.deepEqual([launched[1].timezoneId, launched[1].locale, launched[1].proxy.server], ['Asia/Tokyo', 'ja-JP', `http://127.0.0.1:${fake.port}`]);
});

test('proxy que não funciona: PROXY_FAILED com o motivo, sem abrir, nem com force', async (t) => {
  const { api, launched, create, open, browserLauncher } = await start(t);
  const { id } = await create('A', '127.0.0.1:9:maria:senha-secreta');
  const { status, body } = await api('POST', `/profiles/${id}/open`);
  assert.deepEqual([status, body.error.code], [502, 'PROXY_FAILED']);
  assert.match(body.error.message, /recusou a conexão/);
  assert.equal(await open(id, { force: true }), 'PROXY_FAILED');
  assert.deepEqual([launched.length, browserLauncher.isOpen(id)], [0, false]);
});

test('país mudou: recusa até confirmar, e a confirmação vale para as próximas', async (t) => {
  const fake = await startFakeProxy(t, GERMANY);
  const { api, launched, create, open, close, age } = await start(t);
  const { id, proxy_id } = await create('A', fake.text);
  await open(id);
  await close(id);

  fake.reply = FRANCE;
  age(25);
  const refused = await api('POST', `/profiles/${id}/open`);
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'COUNTRY_CHANGED']);
  assert.match(refused.body.error.message, /de Alemanha \(DE\) para França \(FR\)/);
  // Continua pendente: tentar de novo, ou testar na tela de proxies, não apaga o aviso.
  assert.equal(await open(id), 'COUNTRY_CHANGED');
  await api('POST', `/proxies/${proxy_id}/test`);
  assert.equal(await open(id, { force: 'sim' }), 'COUNTRY_CHANGED');
  assert.equal(launched.length, 1);

  assert.equal(await open(id, { force: true }), 'open');
  assert.deepEqual([launched[1].timezoneId, launched[1].locale], ['Europe/Paris', 'fr-FR']);
  await close(id);
  assert.equal(await open(id), 'open');
  await close(id);

  // Voltar ao país de antes também é mudança; trocar o endereço do proxy começa do zero.
  fake.reply = GERMANY;
  await api('POST', `/proxies/${proxy_id}/test`);
  assert.equal(await open(id), 'COUNTRY_CHANGED');
  await api('PUT', `/proxies/${proxy_id}`, { username: 'outro', password: 'x' });
  assert.equal(await open(id), 'open');
});

test('falha só do serviço: usa os últimos dados; sem nenhum, recusa e explica', async (t) => {
  const fake = await startFakeProxy(t, GERMANY);
  const { api, launched, create, open, close, age } = await start(t);
  const { id } = await create('A', fake.text);
  fake.status = 429;
  const { body } = await api('POST', `/profiles/${id}/open`);
  assert.equal(body.error.code, 'IP_LOOKUP_FAILED');
  assert.match(body.error.message, /Tente mais tarde\. Este proxy nunca foi testado/);
  assert.equal(launched.length, 0);

  fake.status = 200;
  await open(id);
  await close(id);
  age(48);
  fake.status = 500;
  assert.equal(await open(id), 'open');
  assert.equal(launched[1].timezoneId, 'Europe/Berlin');
});

test('pedidos ao mesmo tempo: um teste por proxy, sem abrir duas vezes nem passar do limite', async (t) => {
  const fake = await startFakeProxy(t, GERMANY);
  const { api, launched, create, open, browserLauncher } = await start(t, { maxConcurrentBrowsers: 2 });
  await api('PUT', '/settings', { shared_ip: 'warn' }); // os três dividem o proxy de propósito
  const [a, b, c] = [await create('A', fake.text), await create('B', fake.text), await create('C', fake.text)];
  const results = await Promise.all([a.id, a.id, b.id, c.id].map((id) => open(id)));
  assert.deepEqual(results.sort(), ['BROWSER_LIMIT_REACHED', 'PROFILE_ALREADY_OPEN', 'open', 'open']);
  assert.deepEqual([fake.hits, launched.length, browserLauncher.openCount], [1, 2, 2]);
  const running = [a, b, c].find(({ id }) => browserLauncher.isOpen(id)); // qual chega primeiro varia
  assert.equal(await open(running.id), 'PROFILE_ALREADY_OPEN');
});

test('proxy trocado ou perfil apagado durante o teste: não abre', async (t) => {
  const fake = await startFakeProxy(t, GERMANY);
  const { api, launched, create, open, profileManager } = await start(t);
  const during = async (change) => {
    const { id } = await create('A', `${fake.text}:u${Math.random()}:p`);
    const hits = fake.hits;
    const opening = open(id);
    while (fake.hits === hits) await new Promise((resolve) => { setTimeout(resolve, 1); });
    await change(id);
    return opening;
  };
  assert.equal(await during((id) => profileManager.updateProfile(id, { proxy: null })), 'PROFILE_CHANGED');
  assert.equal(await during((id) => api('DELETE', `/profiles/${id}`)), 'NOT_FOUND');
  assert.equal(launched.length, 0);
});

test('API recusa fuso e idioma inventados', async (t) => {
  const { api } = await start(t);
  const { id } = (await api('POST', '/profiles', { name: 'A', fingerprint_config: { timezoneId: 'Europe/Berlin', locale: 'de-DE' } })).body;
  for (const fingerprint_config of [{ timezoneId: 'Marte/X' }, { locale: 'zz-ZZ' }]) {
    assert.equal((await api('POST', '/profiles', { name: 'B', fingerprint_config })).body.error.code, 'VALIDATION_ERROR');
    assert.equal((await api('PUT', `/profiles/${id}`, { fingerprint_config })).body.error.code, 'VALIDATION_ERROR');
  }
  assert.equal((await api('GET', `/profiles/${id}`)).body.fingerprint_config.timezoneId, 'Europe/Berlin');
});

test('senha e link de rotação não aparecem nas respostas nem no log', async (t) => {
  const fake = await startFakeProxy(t, GERMANY);
  const { api, dir, create, age, close, proxyStore } = await start(t);
  const { id, proxy_id } = await create('A', `${fake.text}:maria:senha-secreta`);
  proxyStore.update(proxy_id, { rotation_url: 'https://x.teste/?k=token-secreto' });
  const seen = [];
  const attempt = async (body) => seen.push((await api('POST', `/profiles/${id}/open`, body)).body);
  await attempt();
  await close(id);
  fake.reply = FRANCE;
  age(25);
  await attempt();
  await attempt({ force: true });
  await close(id);
  age(25);
  fake.hang = true;
  await attempt();
  seen.push((await api('GET', '/proxies')).body);
  assert.deepEqual(seen.map((r) => r.error?.code ?? 'ok'), ['ok', 'COUNTRY_CHANGED', 'ok', 'PROXY_FAILED', 'ok']);
  const everything = JSON.stringify(seen) + fs.readFileSync(path.join(dir, 'app.log'), 'utf8');
  for (const secret of ['senha-secreta', 'token-secreto']) assert.ok(!everything.includes(secret), secret);
});
