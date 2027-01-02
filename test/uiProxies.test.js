import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { FAKE_LOOKUP, startFakeProxy } from './fakeProxies.js';
import { startTestBackend } from './helpers.js';

test('tela de proxies: importar, testar, associar, girar, editar e apagar', async (t) => {
  const fake = await startFakeProxy(t, { username: 'maria', password: 'segredo' });
  let rotations = 0;
  const provider = http.createServer((req, res) => { rotations += 1; res.end('ok'); }).listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => { provider.closeAllConnections(); provider.close(); });

  const copies = [];
  const { url, profileManager, proxyStore } = await startTestBackend(t, { ipLookupUrl: FAKE_LOOKUP, proxyTimeoutMs: 3000, copyText: (text) => copies.push(text) });
  const evil = '<img src=x onerror=alert(1)>';
  await profileManager.createProfile(evil);
  await profileManager.createProfile('Loja');

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click();

  await page.goto(url);
  await click('Proxies');
  await page.getByText('Nenhum proxy ainda').waitFor();

  await click('Importar lista');
  await page.getByLabel('Um por linha').fill(`${fake.text}\n${fake.text}\n1.2.3.4:0:u:segredo\n127.0.0.1:9`);
  await click('Importar');
  await page.getByText('2 cadastrados, 1 repetidos, 1 recusados').waitFor();
  assert.deepEqual(await page.locator('#import-lines li').allTextContents(),
    ['Linha 2: repetido, não foi cadastrado de novo', 'Linha 3: porta do proxy inválida: use um número de 1 a 65535']);
  await shot('proxies-importar');
  await click('Fechar janela');
  await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 50); })); // o evento "close" vem logo depois
  assert.equal(await page.getByLabel('Um por linha').inputValue(), '');

  const row = page.locator('#proxy-rows tr').filter({ hasText: `127.0.0.1:${fake.port}` });
  await click('Testar todos');
  await row.getByText('Funciona,').waitFor();
  await row.getByText('BR, America/Sao_Paulo').waitFor();
  await page.getByText('O proxy recusou a conexão').waitFor();

  const menu = page.locator('#proxy-menu');
  const more = async (name, scope = row) => {
    await click('Mais opções', scope);
    if (name) await click(name, menu);
  };
  await more();
  assert.equal(await menu.getByRole('button', { name: 'Girar IP' }).isVisible(), false); // sem link de rotação
  await shot('proxies-menu');
  await click('Copiar proxy', menu);
  await menu.getByRole('button', { name: 'Copiado', exact: true }).waitFor();
  assert.deepEqual(copies, [`http://maria:segredo@127.0.0.1:${fake.port}`]);
  await shot('proxies-copiado');
  await menu.waitFor({ state: 'hidden' }); // fecha sozinho

  await more('Perfis');
  await page.getByLabel(evil).check();
  await page.getByLabel('Loja').check();
  await click('Salvar');
  await row.getByText('2 perfis saem pelo IP 203.0.113.1').waitFor();
  await more();
  assert.ok(await menu.getByRole('button', { name: 'Apagar' }).isDisabled());
  await page.keyboard.press('Escape');
  assert.equal(proxyStore.list().find((p) => p.last_ip).profiles.length, 2);

  await more('Editar');
  await page.getByLabel('Apelido').fill(evil);
  await page.getByLabel('Link de rotação').fill('file:///c:/x');
  await shot('proxies-editar');
  await click('Salvar');
  await page.getByText('link de rotação inválido').waitFor();
  await page.getByLabel('Link de rotação').fill(`http://127.0.0.1:${provider.address().port}/?k=token`);
  await click('Salvar');
  await shot('proxies-lista');
  await more('Girar IP');
  await row.getByText('IP girado depois do teste').waitFor();
  assert.equal(rotations, 1);
  assert.equal(await page.locator('img').count(), 0);
  const html = await page.content();
  for (const secret of ['segredo', 'k=token']) assert.ok(!html.includes(secret), secret);
  assert.equal(proxyStore.getText(proxyStore.list().find((p) => p.last_ip).id), fake.text); // a senha foi mantida

  // Na tela de perfis: a senha continua certa ao salvar, e dá para escolher outro da lista.
  await page.getByRole('navigation').getByRole('button', { name: 'Perfis' }).click();
  const shop = page.locator('#rows tr').filter({ hasText: 'Loja' });
  const editShop = async () => {
    await click('Mais opções', shop);
    await click('Editar', page.locator('#row-menu'));
  };
  await editShop();
  await page.getByLabel('Anotações').fill('x');
  await click('Salvar');
  await page.locator('#editor').waitFor({ state: 'hidden' });
  const profile = () => profileManager.getAllProfiles().find((p) => p.name === 'Loja');
  assert.deepEqual([profile().notes, profile().proxy], ['x', fake.text]);
  await editShop();
  await page.getByLabel('Escolher da lista').selectOption({ label: '127.0.0.1:9' });
  await shot('perfil-editar');
  await click('Salvar');
  await shop.getByText('127.0.0.1:9', { exact: true }).waitFor();

  await editShop();
  await page.locator('#form [name="proxy"]').fill('');
  await click('Salvar');
  await shop.getByText('Sem proxy').waitFor();
  await click('Proxies');
  const dead = page.locator('#proxy-rows tr').filter({ hasText: 'recusou a conexão' });
  await more('Apagar', dead);
  await dead.waitFor({ state: 'detached' });
  assert.equal(proxyStore.list().length, 1);
  assert.deepEqual(problems, []);
});
