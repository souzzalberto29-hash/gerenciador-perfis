import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { AppSettings, APP_SETTINGS_FILE } from '../src/core/AppSettings.js';
import { FAKE_LOOKUP, startFakeProxy } from './fakeProxies.js';
import { startTestBackend } from './helpers.js';

const OPTIONS = { ipLookupUrl: FAKE_LOOKUP, proxyTimeoutMs: 3000, browserEngine: { name: 'playwright' } };

/** Backend com o navegador de mentira: aqui só importa se o perfil abre ou não. */
async function start(t) {
  const backend = await startTestBackend(t, OPTIONS);
  const open = new Set();
  t.mock.method(backend.browserLauncher, 'open', async ({ id }) => { open.add(id); return { profileId: id, status: 'open', engineVersion: null }; });
  t.mock.method(backend.browserLauncher, 'isOpen', (id) => open.has(id));
  t.mock.method(backend.browserLauncher, 'getStatus', (id) => (open.has(id) ? 'open' : 'closed'));
  const create = (name, proxy = null) => backend.profileManager.createProfile(name, proxy);
  const tryOpen = async ({ id }, body = { shared_ip: 'ask' }) => {
    const { status, body: answer } = await backend.api('POST', `/profiles/${id}/open`, body);
    return status === 200 ? 'abriu' : answer.error;
  };
  return { ...backend, open, create, tryOpen };
}

test('IP repetido: avisa com o mesmo proxy, com outro proxy no mesmo IP e sem proxy', async (t) => {
  const [a, b, c] = await Promise.all([startFakeProxy(t), startFakeProxy(t), startFakeProxy(t, { ip: '203.0.113.9' })]);
  const { create, tryOpen, proxyStore, profileManager, open, api } = await start(t);
  await api('PUT', '/settings', { shared_ip: 'warn' });
  const one = await create('Um', a.text);
  assert.equal(await tryOpen(one), 'abriu'); // sozinho no IP
  const same = await create('Mesmo proxy', a.text);
  const twin = await create('Outro proxy', b.text);
  const alone = await create('Sozinho', c.text);

  const error = await tryOpen(same);
  assert.equal(error.code, 'IP_SHARED');
  assert.equal(error.message, 'Este perfil sai pelo mesmo IP (203.0.113.1) de: Um (aberto agora).');
  assert.match((await tryOpen(twin)).message, /de: Um \(aberto agora\), Mesmo proxy\.$/);
  assert.equal(await tryOpen(alone), 'abriu');
  assert.equal(await tryOpen(twin, { shared_ip: 'accept' }), 'abriu');

  // Sem proxy, todos saem pela internet do PC.
  const bare = await create('Sem 1');
  assert.equal(await tryOpen(bare), 'abriu');
  const bare2 = await create('Sem 2');
  assert.match((await tryOpen(bare2)).message, /sem proxy .* igual a: Sem 1 \(aberto agora\)\.$/);

  // Aberto por um proxy e trocado depois: continua saindo pelo primeiro até fechar.
  profileManager.updateProfile(one.id, { proxy: c.text });
  assert.match((await tryOpen(same)).message, /Um \(aberto agora\)/);
  open.clear();
  assert.doesNotMatch((await tryOpen(same)).message, /Um/);

  // Na lixeira não conta, e quem girou o IP depois do teste também não.
  profileManager.trashProfile(bare.id);
  assert.equal(await tryOpen(bare2), 'abriu');
  proxyStore.recordRotation(profileManager.getProfileById(twin.id).proxy_id);
  assert.equal(await tryOpen(same), 'abriu');
});

test('IP repetido: com proxy já vem sem abrir, vale para qualquer pedido e fica guardada', async (t) => {
  const proxy = await startFakeProxy(t);
  const { create, tryOpen, api, dir } = await start(t);
  const one = await create('Um', proxy.text);
  const two = await create('Dois', proxy.text);
  assert.deepEqual((await api('GET', '/settings')).body, { shared_ip: 'block' });
  assert.equal((await tryOpen(two)).code, 'IP_SHARED_BLOCKED');
  assert.deepEqual((await api('PUT', '/settings', { shared_ip: 'warn' })).body, { shared_ip: 'warn' });
  assert.deepEqual(new AppSettings(dir).get(), { shared_ip: 'warn' }); // quem desligou continua desligado
  assert.equal(await tryOpen(one, {}), 'abriu'); // pela API, sem pedir o aviso
  assert.equal((await api('PUT', '/settings', { shared_ip: 'talvez' })).status, 400);
  assert.equal((await api('PUT', '/settings')).status, 400);
  assert.deepEqual((await api('PUT', '/settings', { shared_ip: 'block' })).body, { shared_ip: 'block' });
  for (const body of [{}, { shared_ip: 'ask' }, { shared_ip: 'accept', force: true }]) {
    const error = await tryOpen(two, body);
    assert.equal(error.code, 'IP_SHARED_BLOCKED');
    assert.match(error.message, /O perfil não foi aberto\.$/);
  }

  // Sem proxy a opção não trava: só avisa.
  await create('Sem 1');
  const bare = await create('Sem 2');
  assert.equal((await tryOpen(bare)).code, 'IP_SHARED');
  assert.equal(await tryOpen(bare, { shared_ip: 'accept' }), 'abriu');

  assert.deepEqual(new AppSettings(dir).get(), { shared_ip: 'block' });
  await fs.rm(path.join(dir, APP_SETTINGS_FILE));
  assert.deepEqual(new AppSettings(dir).get(), { shared_ip: 'block' });
  t.mock.method(console, 'error', () => {});
  await fs.writeFile(path.join(dir, APP_SETTINGS_FILE), '{ruim');
  assert.deepEqual(new AppSettings(dir).get(), { shared_ip: 'block' });
});

test('tela: IP repetido não abre com proxy, só avisa sem proxy, e a opção desliga', async (t) => {
  const proxy = await startFakeProxy(t);
  const { create, url, open } = await start(t);
  const loja = await create('Loja', proxy.text);
  await create('Anúncios', proxy.text);
  await create('Sem proxy 1');
  await create('Sem proxy 2');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const dialog = page.locator('#shared-ip-dialog');
  const row = page.locator('#rows tr').filter({ hasText: 'Loja' });
  const press = (name, scope = dialog) => scope.getByRole('button', { name, exact: true }).click();

  await page.goto(url);
  const bare = page.locator('#rows tr').filter({ hasText: 'Sem proxy 1' });
  await press('Abrir', bare);
  await dialog.getByText('igual a: Sem proxy 2.').waitFor();
  await dialog.getByText('Em perfis sem proxy, o programa só avisa.').waitFor();
  await shot('ip-sem-proxy');
  await press('Cancelar');
  await bare.getByRole('button', { name: 'Abrir', exact: true }).and(page.locator(':enabled')).waitFor();
  assert.equal(open.size, 0);

  await press('Abrir', row);
  await dialog.getByText('Perfil não aberto: IP repetido').waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Abrir mesmo assim' }).isVisible(), false);
  await shot('ip-bloqueado');
  await press('Trocar o proxy');
  await page.getByText('Editar perfil').waitFor();
  await press('Cancelar', page.locator('#editor'));

  // Em massa, bloqueado: sem pergunta, com o motivo no topo.
  await row.getByRole('checkbox').check();
  await page.locator('#bulk-open').click();
  await page.locator('#message').getByText(/Loja: Este perfil sai pelo mesmo IP/).waitFor();
  assert.equal(open.size, 0);

  await page.getByRole('navigation').getByRole('button', { name: 'Proxies' }).click();
  await page.locator('#block-shared-ip:enabled:checked').waitFor(); // já vem ligada
  await shot('ip-opcao');
  await page.getByLabel('Não abrir perfil com IP repetido').uncheck();
  await page.locator('#block-shared-ip:enabled:not(:checked)').waitFor();
  await page.getByRole('navigation').getByRole('button', { name: 'Perfis' }).click();
  await page.locator('#bulk-open').click();
  await press('Cancelar');
  await page.locator('#message').getByText(/Loja: não foi aberto\./).waitFor();
  assert.equal(open.size, 0);
  await press('Abrir', row);
  await press('Abrir mesmo assim');
  await row.getByText('Aberto', { exact: true }).waitFor();
  assert.deepEqual([...open], [loja.id]);
  assert.deepEqual(problems, []);
});
