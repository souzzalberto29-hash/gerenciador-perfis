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
  const { create, tryOpen, proxyStore, profileManager, open } = await start(t);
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

test('IP repetido: a opção de não abrir vale para qualquer pedido e fica guardada', async (t) => {
  const { create, tryOpen, api, dir } = await start(t);
  const one = await create('Um');
  await create('Dois');
  assert.deepEqual((await api('GET', '/settings')).body, { shared_ip: 'warn' });
  assert.equal(await tryOpen(one, {}), 'abriu'); // quem usa a API sem pedir o aviso segue como antes
  const two = await create('Três');
  assert.equal((await api('PUT', '/settings', { shared_ip: 'talvez' })).status, 400);
  assert.equal((await api('PUT', '/settings')).status, 400);
  assert.deepEqual((await api('PUT', '/settings', { shared_ip: 'block' })).body, { shared_ip: 'block' });
  for (const body of [{}, { shared_ip: 'ask' }, { shared_ip: 'accept', force: true }]) {
    const error = await tryOpen(two, body);
    assert.equal(error.code, 'IP_SHARED_BLOCKED');
    assert.match(error.message, /O perfil não foi aberto\.$/);
  }
  assert.deepEqual(new AppSettings(dir).get(), { shared_ip: 'block' });
  t.mock.method(console, 'error', () => {});
  await fs.writeFile(path.join(dir, APP_SETTINGS_FILE), '{ruim');
  assert.deepEqual(new AppSettings(dir).get(), { shared_ip: 'warn' });
});

test('tela: IP repetido pergunta antes de abrir, leva a trocar o proxy e pode bloquear', async (t) => {
  const { create, url, open } = await start(t);
  const loja = await create('Loja');
  await create('Anúncios');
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
  await press('Abrir', row);
  await dialog.getByText('igual a: Anúncios.').waitFor();
  await shot('ip-aviso');
  await press('Cancelar');
  await row.getByRole('button', { name: 'Abrir', exact: true }).and(page.locator(':enabled')).waitFor();
  assert.equal(open.size, 0);

  await press('Abrir', row);
  await press('Trocar o proxy');
  await page.getByText('Editar perfil').waitFor();
  await shot('ip-editar');
  await press('Cancelar', page.locator('#editor'));

  await page.getByRole('navigation').getByRole('button', { name: 'Proxies' }).click();
  await page.getByLabel('Não abrir perfil com IP repetido').check();
  await page.locator('#block-shared-ip:enabled:checked').waitFor();
  await shot('ip-opcao');
  await page.getByRole('navigation').getByRole('button', { name: 'Perfis' }).click();
  await press('Abrir', row);
  await dialog.getByText('Perfil não aberto: IP repetido').waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Abrir mesmo assim' }).isVisible(), false);
  await shot('ip-bloqueado');
  await page.keyboard.press('Escape');

  // Em massa, bloqueado: sem pergunta, com o motivo no topo.
  await page.getByLabel('Selecionar todos desta página').check();
  await page.locator('#bulk-open').click();
  await page.locator('#message').getByText(/Loja: Este perfil está sem proxy/).waitFor();
  assert.equal(open.size, 0);

  await page.getByRole('navigation').getByRole('button', { name: 'Proxies' }).click();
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
