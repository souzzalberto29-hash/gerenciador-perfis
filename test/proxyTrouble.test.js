import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { chromium } from 'playwright';
import { ProxyWatch } from '../src/proxy/ProxyWatch.js';
import { editDatabase } from './autoRegion.js';
import { FAKE_LOOKUP, startFakeProxy } from './fakeProxies.js';
import { createFakeShop } from './fakeShop.js';
import { startTestBackend } from './helpers.js';

const HOUR_MS = 60 * 60 * 1000;

/** Navegador de mentira nos perfis. O chromium.launch, que abre a tela, continua o de verdade. */
async function start(t, overrides) {
  t.mock.method(console, 'error', () => {});
  t.mock.method(chromium, 'launchPersistentContext', async () => {
    const context = new EventEmitter();
    context.pages = () => [];
    context.browser = () => null;
    context.close = async () => { context.emit('close'); };
    return context;
  });
  const shop = createFakeShop();
  const backend = await startTestBackend(t, {
    ipLookupUrl: FAKE_LOOKUP, proxyTimeoutMs: 500, defaultLanguage: 'pt-BR',
    shop: async (route, body) => shop.answer(route.replace('proxies/', ''), body)[1], ...overrides,
  });
  const purchased = (proxyId, { expired = 0, hours }) => editDatabase(backend.dir, (db) => db
    .prepare("INSERT INTO purchases (id, proxy_id, kind, country, expires_at, expired) VALUES ('s1', ?, 'isp', 'USA', ?, ?)")
    .run(proxyId, new Date(Date.now() + hours * HOUR_MS).toISOString(), expired));
  const open = async (id) => (await backend.api('POST', `/profiles/${id}/open`)).body;
  const down = async () => (await backend.api('GET', '/status')).body.proxies_down;
  return { ...backend, purchased, open, down };
}

test('comprada e vencida: não abre nem testa; no fim do prazo, só recusa se não funcionar', async (t) => {
  const fake = await startFakeProxy(t);
  const { api, profileManager, purchased, open, dir } = await start(t);
  const { id, proxy_id: proxyId } = await profileManager.createProfile('Loja', fake.text);
  purchased(proxyId, { hours: -20 });
  assert.equal((await open(id)).status, 'open', 'o prazo é só o dia: enquanto o servidor não diz que venceu, vale o teste');
  await api('POST', `/profiles/${id}/close`);

  fake.hang = true;
  const late = (await open(id)).error;
  assert.equal(late.code, 'PROXY_RENEW');
  assert.match(late.message, /renove logo/);

  fake.hang = false;
  editDatabase(dir, (db) => db.prepare('UPDATE purchases SET expired = 1').run());
  const { hits } = fake;
  const gone = (await open(id)).error;
  assert.equal(gone.code, 'PROXY_EXPIRED');
  assert.match(gone.message, /não volta/);
  assert.equal(fake.hits, hits);
});

test('comprada e no prazo, mas fora do ar: PROXY_FAILED, sem falar em renovar', async (t) => {
  const { profileManager, purchased, open } = await start(t);
  const { id, proxy_id: proxyId } = await profileManager.createProfile('Loja', '127.0.0.1:9');
  purchased(proxyId, { hours: 48 });
  assert.equal((await open(id)).error.code, 'PROXY_FAILED');
});

test('só o serviço de consulta fora do ar: o proxy não é dado como ruim, e o perfil abre', async (t) => {
  const fake = await startFakeProxy(t);
  const { api, profileManager, proxyStore, open } = await start(t, { proxyPingUrl: `${FAKE_LOOKUP}segunda-opiniao` });
  const { id, proxy_id: proxyId } = await profileManager.createProfile('A', fake.text);
  await open(id);
  await api('POST', `/profiles/${id}/close`);
  // A consulta não tem resposta; a segunda opinião, pelo mesmo proxy, tem.
  Object.defineProperty(fake, 'hang', { get: () => fake.requests.at(-1).startsWith('GET / ') });
  assert.equal((await open(id)).status, 'open');
  assert.equal(proxyStore.get(proxyId).last_test_ok, true);
});

test('vigia: avisa na segunda falha seguida, não fecha o perfil, e some ao voltar', async (t) => {
  const fake = await startFakeProxy(t);
  const { api, profileManager, proxyWatch, browserLauncher, open, down } = await start(t);
  const { id, proxy_id: proxyId } = await profileManager.createProfile('Loja', fake.text);
  await proxyWatch.check();
  assert.equal(fake.hits, 0, 'perfil fechado não é vigiado');
  await open(id);

  fake.hang = true;
  await proxyWatch.check();
  assert.deepEqual(await down(), []);
  await proxyWatch.check();
  const [warning] = await down();
  assert.deepEqual([warning.id, warning.profiles, warning.address], [proxyId, ['Loja'], `127.0.0.1:${fake.port}`]);
  assert.equal(browserLauncher.getStatus(id), 'open');

  fake.hang = false;
  await proxyWatch.check();
  assert.deepEqual(await down(), []);

  fake.hang = true;
  await proxyWatch.check();
  await proxyWatch.check();
  assert.equal((await down()).length, 1);
  fake.hang = false;
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  await api('POST', `/proxies/${proxyId}/test`);
  assert.deepEqual(await down(), [], 'testar na tela também tira o aviso');

  fake.hang = true;
  await proxyWatch.check();
  await api('POST', `/profiles/${id}/close`);
  assert.deepEqual(await down(), []);
});

test('vigia: duas falhas separadas por um acerto não avisam', async () => {
  const answers = [false, true, false];
  const watch = new ProxyWatch({
    service: { openProxies: () => new Map([['p', ['a']]]), ping: async () => answers.shift() },
    store: { list: () => [{ id: 'p', name: '', address: 'x:1', last_success_at: null }] }, profileName: (id) => id,
  });
  for (let i = 0; i < 3; i++) await watch.check();
  assert.deepEqual(watch.describe(), []);
});

test('tela: aviso de queda, renovar no fim do prazo e proxy vencida', async (t) => {
  const fake = await startFakeProxy(t);
  const evil = '<img src=x onerror=alert(1)>';
  const { url, dir, profileManager, browserLauncher, purchased, open } = await start(t, { proxyWatchMs: 300, browserEngine: { name: 'playwright' } });
  const { id, proxy_id: proxyId } = await profileManager.createProfile(evil, fake.text);
  await open(id);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(15000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  await page.goto(url);
  const warning = page.locator('#proxies-down');
  assert.ok(await warning.isHidden());
  fake.hang = true;
  await warning.getByText('continua aberto, mas os sites podem não carregar').waitFor();
  assert.ok((await warning.textContent()).includes(evil));
  await shot('proxy-1-caiu');
  assert.equal(browserLauncher.getStatus(id), 'open');

  await browserLauncher.close(id);
  await warning.waitFor({ state: 'hidden' });
  purchased(proxyId, { hours: -1 });
  const row = page.locator('#rows tr');
  const dialogs = [];
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); dialog.accept(); });
  await row.getByRole('button', { name: 'Abrir', exact: true }).click();
  await page.locator('#pix').getByRole('heading', { name: 'Renovar proxy ISP USA' }).waitFor();
  assert.match(dialogs[0], /renove logo para não perder o IP\. Renovar agora, por Pix\?/);
  await shot('proxy-2-renovar');
  await page.locator('#pix').getByRole('button', { name: 'Fechar janela' }).click();

  editDatabase(dir, (db) => db.prepare('UPDATE purchases SET expired = 1').run());
  await page.locator('#expiring').getByText('e o IP não volta. Compre outra').waitFor();
  await row.getByRole('button', { name: 'Abrir', exact: true }).click();
  await page.locator('#message').getByText('O perfil não foi aberto').waitFor();
  await shot('proxy-3-vencida');
  assert.equal(await page.locator('img').count(), 0);
  assert.deepEqual(problems, []);
});
