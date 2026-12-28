import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import { DEFAULT_FINGERPRINT } from '../src/core/fingerprint.js';
import { parseProxy } from '../src/utils/proxy.js';
import { startTestBackend } from './helpers.js';

test('parseProxy aceita os dois formatos e recusa o resto', () => {
  assert.equal(parseProxy(null), null);
  assert.equal(parseProxy(''), null);
  assert.deepEqual(parseProxy('1.2.3.4:8080'), { server: 'http://1.2.3.4:8080' });
  assert.deepEqual(parseProxy('1.2.3.4:8080:user:pa:ss'), {
    server: 'http://1.2.3.4:8080', username: 'user', password: 'pa:ss',
  });
  assert.deepEqual(parseProxy('socks5://1.2.3.4:1080'), { server: 'socks5://1.2.3.4:1080' });
  assert.deepEqual(parseProxy(' SOCKS5://1.2.3.4:1080:user:pa:ss'), {
    server: 'socks5://1.2.3.4:1080', username: 'user', password: 'pa:ss',
  });
  assert.deepEqual(parseProxy('http://1.2.3.4:80'), { server: 'http://1.2.3.4:80' });
  for (const bad of ['ftp://1.2.3.4:80', 'socks5://', '1.2.3.4', '1.2.3.4:0', '1.2.3.4:99999', '1.2.3.4:80:user', '1.2.3.4:80::x', ':80', 'a b:80', 123]) {
    assert.throws(() => parseProxy(bad), { code: 'VALIDATION_ERROR' }, String(bad));
  }
});

test('criar, listar, buscar, alterar e apagar', async (t) => {
  const { api } = await startTestBackend(t);

  const created = await api('POST', '/profiles', { name: ' Loja 1 ', proxy: '1.2.3.4:80', tags: ['a', 'a'] });
  assert.equal(created.status, 201);
  const { id, userDataDir } = created.body;
  assert.equal(created.body.name, 'Loja 1');
  assert.deepEqual(created.body.tags, ['a']);
  assert.equal(created.body.status, 'closed');
  assert.ok(fs.existsSync(userDataDir));

  await api('POST', '/profiles', { name: 'Loja 2' });
  assert.deepEqual((await api('GET', '/profiles')).body.map((p) => p.name), ['Loja 2', 'Loja 1']);

  const updated = await api('PUT', `/profiles/${id}`, { proxy: null, fingerprint_config: { colorScheme: 'dark' } });
  assert.equal(updated.body.proxy, null);
  assert.equal(updated.body.name, 'Loja 1');
  assert.deepEqual(updated.body.fingerprint_config, { ...DEFAULT_FINGERPRINT, colorScheme: 'dark' });
  assert.deepEqual((await api('GET', `/profiles/${id}`)).body, updated.body);

  assert.deepEqual((await api('DELETE', `/profiles/${id}`)).body, { id, trashed: true });
  assert.ok(fs.existsSync(userDataDir));
  assert.deepEqual((await api('DELETE', `/trash/${id}`)).body, { id, folderRemoved: true });
  assert.ok(!fs.existsSync(userDataDir));
  assert.equal((await api('GET', `/profiles/${id}`)).status, 404);
});

test('lixeira: some da lista, volta com tudo, guarda o proxy e vence em 30 dias', async (t) => {
  const { api, profileManager, proxyStore } = await startTestBackend(t);
  const { body: before } = await api('POST', '/profiles', { name: 'Loja', proxy: '1.2.3.4:80:maria:segredo', group_name: 'Clientes', tags: ['a'] });
  const { id, proxy_id: proxyId, userDataDir } = before;
  fs.writeFileSync(`${userDataDir}/cookies`, 'login');
  assert.equal((await api('DELETE', `/trash/${id}`)).status, 404); // só apaga de vez quem está na lixeira
  await api('DELETE', `/profiles/${id}`);

  assert.deepEqual((await api('GET', '/profiles')).body, []);
  assert.equal((await api('GET', '/status')).body.profiles.total, 0);
  for (const [method, route, body] of [['GET', ''], ['PUT', '', { name: 'x' }], ['DELETE', ''], ['POST', '/open']]) {
    assert.equal((await api(method, `/profiles/${id}${route}`, body)).status, 404, method + route);
  }
  const { body: [trashed] } = await api('GET', '/trash');
  assert.equal(trashed.proxy, '1.2.3.4:80:maria:********');
  assert.equal(Date.parse(trashed.expires_at) - Date.parse(trashed.deleted_at), 30 * 86400000);
  assert.deepEqual(proxyStore.get(proxyId).profiles, []);
  const refused = await api('DELETE', `/proxies/${proxyId}`);
  assert.match(refused.body.error.message, /lixeira/);

  await profileManager.purgeExpired(Date.parse(trashed.expires_at) - 1);
  assert.deepEqual((await api('POST', `/trash/${id}/restore`)).body, before);
  assert.equal(fs.readFileSync(`${userDataDir}/cookies`, 'utf8'), 'login');
  assert.equal((await api('POST', `/trash/${id}/restore`)).status, 404);

  await api('DELETE', `/profiles/${id}`);
  await profileManager.purgeExpired(Date.now() + 31 * 86400000);
  assert.deepEqual((await api('GET', '/trash')).body, []);
  assert.ok(!fs.existsSync(userDataDir));
  assert.equal((await api('DELETE', `/proxies/${proxyId}`)).status, 200);
});

test('entradas inválidas viram erro claro', async (t) => {
  const { api, url, profileManager } = await startTestBackend(t);
  const { id } = await profileManager.createProfile('x');

  for (const body of [undefined, {}, { name: 1 }, { name: 'x', proxy: 'ruim' }, { name: 'x', tags: 'a' },
    { name: 'x', fingerprint_config: { canvas: 1 } }, { name: 'x', fingerprint_config: { viewport: { width: 1 } } }]) {
    assert.equal((await api('POST', '/profiles', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await api('PUT', `/profiles/${id}`, {})).status, 400);
  for (const [method, route] of [['PUT', '/profiles/nada'], ['DELETE', '/profiles/nada'],
    ['POST', '/profiles/nada/open'], ['POST', '/profiles/nada/close'], ['GET', '/nada']]) {
    assert.equal((await api(method, route, method === 'PUT' ? { name: 'a' } : undefined)).status, 404);
  }
  const broken = await fetch(`${url}/profiles`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
  });
  assert.equal(broken.status, 400);
  assert.equal(profileManager.getAllProfiles().length, 1);
});

test('sites não conseguem usar a API; origem liberada consegue', async (t) => {
  const { api, url } = await startTestBackend(t, { allowedOrigins: ['http://localhost:5173'] });
  assert.equal((await api('POST', '/browsers/close-all', undefined, { origin: 'https://site.com' })).status, 403);
  assert.equal((await api('GET', '/profiles', undefined, { origin: 'http://localhost:5173' })).status, 200);

  // A página da própria API passa; outra porta da mesma máquina, não.
  assert.equal((await api('POST', '/browsers/close-all', undefined, { origin: url })).status, 200);
  assert.equal((await api('GET', '/profiles', undefined, { origin: 'http://127.0.0.1:1' })).status, 403);

  // DNS rebinding: o domínio do site aponta para 127.0.0.1, mas o Host denuncia.
  const status = await new Promise((resolve, reject) => {
    http.get(`${url}/profiles`, { headers: { host: 'site.com' } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 403);
});

test('1000 perfis: listagem rápida', async (t) => {
  const { api, profileManager } = await startTestBackend(t);
  for (let i = 0; i < 1000; i += 1) await profileManager.createProfile(`Perfil ${i}`);
  const start = performance.now();
  const { body } = await api('GET', '/profiles');
  const ms = performance.now() - start;
  t.diagnostic(`GET /profiles com 1000: ${ms.toFixed(0)} ms`);
  assert.equal(body.length, 1000);
  assert.ok(ms < 1000);
});
