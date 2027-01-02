import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { startServer } from '../src/server.js';
import { startFakeAccounts } from './fakeAccounts.js';
import { createFakeShop } from './fakeShop.js';

test('tela: comprar, pagar, receber, renovar e avisos', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'perfis-tela-compra-'));
  for (const level of ['debug', 'info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const fake = await startFakeAccounts(t);
  const shop = createFakeShop();
  fake.shop = shop.answer;
  shop.expiresAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
  const backend = await startServer({
    host: '127.0.0.1', port: 0, dbPath: path.join(dir, 'profiles.db'), profilesPath: path.join(dir, 'profiles'),
    maxConcurrentBrowsers: 10, headless: true, allowedOrigins: [], account: fake.account,
  });
  t.after(async () => {
    await backend.stop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  await backend.account.login({ email: 'ana@teste.com', password: 'senha certa' });
  const evil = '<img src=x onerror=alert(1)>';
  await backend.profileManager.createProfile(evil);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click();

  await page.goto(backend.url);
  await click('Proxies');
  await click('Comprar proxy');
  const buy = page.locator('#buy');
  await buy.getByLabel('Tipo').selectOption({ label: 'ISP, R$\u00a035,00 por 30 dias (para perfis principais)' });
  await buy.getByLabel('País').selectOption('Brasil');
  await buy.getByLabel('Perfil que vai usar').selectOption(evil);
  await shot('compra-1-escolher');
  await click('Gerar Pix', buy);

  const pix = page.locator('#pix');
  await pix.getByRole('heading', { name: 'Comprar proxy ISP BRA' }).waitFor();
  assert.equal(await pix.getByLabel('Pix copia e cola').inputValue(), '00020126pix');
  assert.equal(await pix.locator('#pix-amount').textContent(), 'R$\u00a035,00');
  assert.ok((await pix.getByRole('img', { name: 'QR Code do Pix' }).boundingBox()).width > 200);
  await click('Copiar código', pix);
  await pix.getByRole('button', { name: 'Copiado' }).waitFor();
  await shot('compra-2-pix');
  shop.charges.get('c1').situacao = 'paga';
  await pix.getByText('Preparando a proxy').waitFor();
  assert.ok(await pix.locator('#pix-pay').isHidden(), 'o QR some: ninguém paga duas vezes');
  await shot('compra-3-paga');
  shop.charges.get('c1').atrasou = true;
  await pix.getByText('Tivemos um problema na hora da entrega').waitFor();
  await shot('atraso-1-pix');
  await click('Fechar janela', pix);
  await page.reload();
  await click('Proxies');
  await page.locator('#orders').getByText('Compra de proxy ISP BRA: paga. Tivemos um problema na hora, e ela chega aqui sozinha.').waitFor();
  await shot('atraso-2-lista');
  shop.deliver('c1');
  const row = page.locator('#proxy-rows tr');
  await row.getByText('É a proxy que você pagou em').waitFor({ timeout: 40000 });
  await shot('atraso-3-chegou');
  await row.getByText('Comprada aqui, vence em').waitFor();
  await row.getByText(evil).waitFor();
  await click('Mais opções', row);
  assert.ok(await page.locator('#proxy-menu').getByRole('button', { name: 'Apagar' }).isDisabled());
  await shot('compra-4-menu');
  await page.keyboard.press('Escape');
  await page.locator('#expiring-proxies').getByText('clique em Renovar').waitFor();
  await shot('compra-4-lista');
  await click('Perfis', page.locator('nav'));
  await page.locator('#expiring').getByText('A proxy 203.0.113.1').waitFor();
  await click('Proxies');

  await click('Renovar', row);
  await pix.getByRole('heading', { name: 'Renovar proxy ISP USA' }).waitFor();
  shop.deliver('c2');
  await pix.getByText('com o mesmo IP').waitFor();
  await click('Fechar janela', pix);
  await page.locator('#expiring-proxies').waitFor({ state: 'hidden' });

  // Sem saldo na loja, a pessoa não fica sem saída.
  shop.onSale = false;
  const answer = shop.answer;
  fake.shop = (route, body, email) => (route === 'loja' ? [200, { ...answer(route, body, email)[1], a_venda: true }] : answer(route, body, email));
  await click('Comprar proxy');
  assert.ok(await buy.getByRole('button', { name: 'Falar com o suporte' }).isHidden());
  await click('Gerar Pix', buy);
  await buy.getByText('indisponível agora').waitFor();
  await shot('suporte-1-indisponivel');
  await click('Falar com o suporte', buy);
  const support = page.locator('#support');
  assert.match(await support.getByLabel('O que está acontecendo?').inputValue(), /^Não consegui comprar uma proxy IPv4 \(USA\)\. Apareceu: "A compra de proxies está indisponível/);
  await support.getByText('Sua mensagem vai para suporte@adsprofiles.com. A resposta chega no e-mail da sua conta.').waitFor();
  assert.equal(await support.getByRole('link', { name: 'Chamar no WhatsApp' }).getAttribute('href'), `${fake.account.url}/suporte`);
  await shot('suporte-2-escrever');
  fake.supportDown = true;
  await click('Enviar', support);
  await support.getByText('Não conseguimos enviar agora.').waitFor();
  assert.notEqual(await support.getByLabel('O que está acontecendo?').inputValue(), '', 'o texto não se perde');
  fake.supportDown = false;
  await click('Enviar', support);
  await support.getByText('Mensagem enviada').waitFor();
  assert.equal(fake.support.length, 1);
  assert.equal(fake.support[0][0], 'ana@teste.com');
  await click('Fechar janela', support);
  await click('Suporte', page.locator('nav'));
  await shot('suporte-3-menu');
  assert.equal(await support.getByLabel('O que está acontecendo?').inputValue(), '');
  await click('Fechar janela', support);
  assert.equal(await page.locator('nav [aria-pressed]').count(), 3, 'Suporte abre janela, não é uma tela');

  problems.splice(0, problems.length, ...problems.filter((p) => !/status of 409/.test(p))); // as duas recusas de propósito
  assert.equal(await page.locator('img').count(), 0);
  assert.ok(!(await page.content()).includes('senha-secreta'));
  assert.deepEqual(problems, []);
});

test('tela: com a venda desligada o botão não aparece', async (t) => {
  const { startTestBackend } = await import('./helpers.js');
  const { url, api } = await startTestBackend(t);
  assert.deepEqual((await api('GET', '/purchases')).body, { on_sale: false, orders: [] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  await page.getByRole('button', { name: 'Proxies', exact: true }).click();
  await page.getByText('Nenhum proxy ainda').waitFor();
  assert.ok(await page.getByRole('button', { name: 'Comprar proxy' }).isHidden());
});
