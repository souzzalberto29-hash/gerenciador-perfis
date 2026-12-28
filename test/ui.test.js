import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { startTestBackend } from './helpers.js';

test('interface: criar, abrir, fechar, editar, buscar e apagar', async (t) => {
  const { url, profileManager } = await startTestBackend(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());

  const response = await page.goto(url);
  assert.match(response.headers()['content-security-policy'], /frame-ancestors 'none'/);
  await page.getByText('Nenhum perfil ainda').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/vazio.png` });

  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('<img src=x onerror=alert(1)>');
  await page.getByLabel('Proxy').fill('ruim');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await page.getByText('proxy inválido').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/form.png` });
  await page.getByLabel('Proxy').fill('socks5://1.2.3.4:1080:maria:segredo');
  await page.getByLabel('Tags').fill('loja, , teste');
  await page.getByRole('button', { name: 'Salvar' }).click();

  const row = page.locator('#rows tr');
  await row.getByText('<img src=x').waitFor();
  assert.equal(await row.locator('.proxy').textContent(), 'socks5://1.2.3.4:1080');
  assert.ok(!(await page.locator('#rows').textContent()).includes('segredo'));
  assert.deepEqual(profileManager.getAllProfiles()[0].tags, ['loja', 'teste']);

  await row.getByRole('button', { name: 'Editar' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Loja 1');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await row.getByText('Loja 1').waitFor();
  assert.equal(profileManager.getAllProfiles()[0].proxy, 'socks5://1.2.3.4:1080:maria:segredo');

  await row.getByRole('button', { name: 'Abrir' }).click();
  await row.getByText('Aberto', { exact: true }).waitFor();
  await page.getByText('1 de 10 abertos').waitFor();
  assert.ok(await row.getByRole('button', { name: 'Apagar' }).isDisabled());
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/lista.png` });
  await row.getByRole('button', { name: 'Fechar' }).click();
  await row.getByText('Fechado', { exact: true }).waitFor();

  await page.getByLabel('Buscar').fill('nada');
  await page.getByText('Nenhum perfil com essa busca').waitFor();
  await page.getByLabel('Buscar').fill('TESTE');
  await row.getByRole('button', { name: 'Apagar' }).click();
  await page.getByText('Nenhum perfil ainda').waitFor();
  assert.equal(profileManager.countProfiles(), 0);
  assert.deepEqual(problems, []);
});
