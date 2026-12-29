import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startServer } from '../src/server.js';
import { startFakeAccounts } from './fakeAccounts.js';
import { createFakeShop } from './fakeShop.js';

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'perfis-compra-'));
  for (const level of ['debug', 'info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const fake = await startFakeAccounts(t);
  const shop = createFakeShop();
  fake.shop = shop.answer;
  let backend = null;
  const stop = async () => { await backend?.stop(); backend = null; };
  t.after(async () => {
    await stop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const start = async () => {
    await stop();
    backend = await startServer({
      host: '127.0.0.1', port: 0, dbPath: path.join(dir, 'profiles.db'), profilesPath: path.join(dir, 'profiles'),
      logPath: path.join(dir, 'app.log'), maxConcurrentBrowsers: 10, headless: true, allowedOrigins: [], account: fake.account,
    });
  };
  const api = async (method, route, body) => {
    const res = await fetch(backend.url + route, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const until = async (check) => {
    for (let i = 0; i < 200; i++) {
      const value = await check();
      if (value) return value;
      await new Promise((resolve) => { setTimeout(resolve, 25); });
    }
    return assert.fail('não aconteceu a tempo');
  };
  const login = (email = 'ana@teste.com') => api('POST', '/account/login', { email, password: 'senha certa' });
  const profile = async (name) => (await api('POST', '/profiles', { name })).body;
  await start();
  await login();
  return { dir, fake, shop, api, start, stop, login, until, profile };
}
const refused = ({ status, body }, code) => assert.deepEqual([status, body.error?.code], [409, code]);

test('compra: o Pix pago põe a proxy no perfil escolhido, e a senha não aparece', async (t) => {
  const { api, shop, profile, dir } = await setup(t);
  const store = await profile('Loja');
  const catalog = (await api('GET', '/purchases/catalog')).body;
  assert.deepEqual(catalog.kinds.map((k) => [k.kind, k.price_cents, k.countries[0].name]), [['ipv4', 2500, 'Estados Unidos'], ['isp', 3500, 'Estados Unidos']]);

  const { status, body: pix } = await api('POST', '/purchases', { kind: 'isp', country: 'USA', profile_id: store.id, price: 1 });
  assert.deepEqual([status, pix.status, pix.amount_cents, pix.code, pix.qr.size], [201, 'pending', 3500, '00020126pix', 21]);
  assert.deepEqual(shop.calls.find(([route]) => route === 'comprar')[1], { tipo: 'isp', pais: 'USA' }, 'nem preço nem perfil saem daqui');
  assert.equal((await api('GET', `/purchases/${pix.id}`)).body.status, 'pending');
  assert.equal((await api('GET', '/proxies')).body.length, 0);

  shop.deliver(pix.id);
  assert.equal((await api('GET', `/purchases/${pix.id}`)).body.status, 'delivered');
  const list = await api('GET', '/proxies');
  const [proxy] = list.body;
  assert.deepEqual([list.body.length, proxy.type, proxy.host, proxy.port, proxy.name], [1, 'socks5', '203.0.113.1', 50101, 'ISP USA']);
  assert.deepEqual(proxy.purchase, { kind: 'isp', country: 'USA', expired: false, expires_at: shop.expiresAt, late_since: null });
  assert.deepEqual(proxy.profiles, [{ id: store.id, name: 'Loja' }]);

  const everything = JSON.stringify([list.body, (await api('GET', '/purchases')).body]) + await fs.readFile(path.join(dir, 'app.log'), 'utf8');
  assert.ok(!everything.includes('senha-secreta'));
  if (process.platform === 'win32') {
    for (const file of ['profiles.db', 'profiles.db-wal']) {
      const bytes = await fs.readFile(path.join(dir, file)).catch(() => Buffer.alloc(0));
      assert.ok(!bytes.includes('senha-secreta'), file);
    }
  }
});

test('proxy comprada serve a um perfil só, por qualquer caminho', async (t) => {
  const { api, shop, profile } = await setup(t);
  const [a, b] = [await profile('A'), await profile('B')];
  const { body: pix } = await api('POST', '/purchases', { kind: 'isp', country: 'USA', profile_id: a.id });
  shop.deliver(pix.id);
  await api('GET', `/purchases/${pix.id}`);
  const [proxy] = (await api('GET', '/proxies')).body;
  const text = 'socks5://203.0.113.1:50101:user-s1:senha-secreta-s1';

  refused(await api('PUT', `/profiles/${b.id}`, { proxy_id: proxy.id }), 'PROXY_EXCLUSIVE');
  refused(await api('PUT', `/profiles/${b.id}`, { proxy: text }), 'PROXY_EXCLUSIVE');
  refused(await api('POST', '/profiles', { name: 'C', proxy_id: proxy.id }), 'PROXY_EXCLUSIVE');
  assert.equal((await api('PUT', `/profiles/${a.id}`, { name: 'A2', proxy_id: proxy.id })).status, 200, 'o dono continua podendo ser editado');

  await api('DELETE', `/profiles/${a.id}`);
  const trashed = await api('PUT', `/profiles/${b.id}`, { proxy_id: proxy.id });
  assert.match(trashed.body.error.message, /A2, na lixeira/);
  await api('POST', `/trash/${a.id}/restore`);
  await api('PUT', `/profiles/${a.id}`, { proxy_id: null });
  assert.equal((await api('PUT', `/profiles/${b.id}`, { proxy_id: proxy.id })).status, 200, 'solta de um, vai para o outro');
});

test('proxy comprada: apelido muda, endereço não, e só apaga depois de vencer', async (t) => {
  const { api, shop, start } = await setup(t);
  const { body: pix } = await api('POST', '/purchases', { kind: 'ipv4', country: 'BRA' });
  shop.deliver(pix.id);
  await api('GET', `/purchases/${pix.id}`);
  const [proxy] = (await api('GET', '/proxies')).body;
  assert.deepEqual(proxy.profiles, []);
  assert.equal((await api('PUT', `/proxies/${proxy.id}`, { type: 'socks5', host: proxy.host, port: proxy.port, username: proxy.username, name: 'Minha' })).body.name, 'Minha');
  refused(await api('PUT', `/proxies/${proxy.id}`, { host: '9.9.9.9' }), 'PROXY_PURCHASED');
  refused(await api('DELETE', `/proxies/${proxy.id}`), 'PROXY_PURCHASED');

  shop.proxies[0].situacao = 'vencida';
  await start(); // ao ligar, confere com o servidor
  let list;
  for (let i = 0; i < 100 && !list?.[0]?.purchase.expired; i++) {
    await new Promise((resolve) => { setTimeout(resolve, 25); });
    list = (await api('GET', '/proxies')).body;
  }
  assert.equal(list[0].purchase.expired, true);
  assert.equal((await api('DELETE', `/proxies/${proxy.id}`)).status, 200);
});

test('pago com o programa fechado: a proxy chega ao abrir, no perfil escolhido, uma vez só', async (t) => {
  const { api, shop, profile, start, stop, until } = await setup(t);
  const store = await profile('Loja');
  const { body: pix } = await api('POST', '/purchases', { kind: 'isp', country: 'USA', profile_id: store.id });
  await stop();
  shop.deliver(pix.id);
  await start();
  const list = await until(async () => { const { body } = await api('GET', '/proxies'); return body.length && body; });
  assert.deepEqual(list.map((p) => p.profiles[0]?.name), ['Loja']);
  await start();
  await until(async () => shop.calls.filter(([route]) => route === 'minhas').length >= 3);
  assert.equal((await api('GET', '/proxies')).body.length, 1);
  assert.equal(shop.calls.filter(([route]) => route === 'acesso').length, 1);
});

test('renovar muda o vencimento e mantém a proxy', async (t) => {
  const { api, shop } = await setup(t);
  const { body: pix } = await api('POST', '/purchases', { kind: 'isp', country: 'USA' });
  shop.deliver(pix.id);
  await api('GET', `/purchases/${pix.id}`);
  const [before] = (await api('GET', '/proxies')).body;
  assert.equal(before.purchase.late_since, null, 'saiu na hora: nenhum aviso de atraso');
  const { status, body: renewal } = await api('POST', `/proxies/${before.id}/renew`);
  assert.deepEqual([status, renewal.renewal], [201, true]);
  assert.deepEqual(shop.calls.at(-1), ['renovar', { proxy: 's1' }]);
  shop.deliver(renewal.id);
  await api('GET', `/purchases/${renewal.id}`);
  const list = (await api('GET', '/proxies')).body;
  assert.deepEqual([list.length, list[0].id, list[0].host, list[0].purchase.expires_at], [1, before.id, before.host, '2030-03-02T00:00:00.000Z']);

  const { body: own } = await api('POST', '/proxies', { proxy: '1.2.3.4:80' });
  refused(await api('POST', `/proxies/${own.id}/renew`), 'NOT_PURCHASED');
});

test('perfil inventado não gera Pix; venda desligada e servidor fora explicam', async (t) => {
  const { api, shop } = await setup(t);
  assert.equal((await api('POST', '/purchases', { kind: 'isp', country: 'USA', profile_id: 'x' })).status, 404);
  assert.equal(shop.charges.size, 0);
  shop.onSale = false;
  refused(await api('POST', '/purchases', { kind: 'isp', country: 'USA' }), 'VENDA_INDISPONIVEL');
  shop.offlineFor.add('loja');
  assert.equal((await api('GET', '/purchases/catalog')).body.error.code, 'ACCOUNT_OFFLINE');
});

test('perfil apagado durante a compra: a proxy chega mesmo assim', async (t) => {
  const { api, shop, profile } = await setup(t);
  const store = await profile('Loja');
  const { body: pix } = await api('POST', '/purchases', { kind: 'isp', country: 'USA', profile_id: store.id });
  await api('DELETE', `/profiles/${store.id}`);
  shop.deliver(pix.id);
  assert.equal((await api('GET', `/purchases/${pix.id}`)).body.status, 'delivered');
  assert.deepEqual((await api('GET', '/proxies')).body.map((p) => p.profiles), [[]]);
});

test('cada conta só recebe as proxies dela', async (t) => {
  const { api, shop, login, until } = await setup(t);
  const { body: pix } = await api('POST', '/purchases', { kind: 'isp', country: 'USA' });
  shop.deliver(pix.id);
  await api('GET', `/purchases/${pix.id}`);
  await api('POST', '/account/logout');
  assert.equal((await api('GET', '/purchases')).status, 401);
  const before = shop.calls.length;
  await login('bia@teste.com');
  await until(() => shop.calls.length > before);
  assert.deepEqual((await api('GET', '/proxies')).body, []);
});
