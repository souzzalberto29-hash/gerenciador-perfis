import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { startTestBackend } from './helpers.js';

test('interface: criar, abrir, fechar, editar, buscar e apagar', async (t) => {
  const { url, profileManager, proxyStore, proxyService } = await startTestBackend(t, { browserEngine: { name: 'playwright' } }); // o Clearcote exige download
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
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
  await page.locator('#form').getByLabel('Proxy').fill('ruim');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await page.getByText('proxy inválido').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/form.png` });
  await page.locator('#form').getByLabel('Proxy').fill('socks5://1.2.3.4:1080:maria:segredo');
  await page.getByLabel('Tags').fill('loja, , teste');
  await page.getByRole('button', { name: 'Salvar' }).click();

  const row = page.locator('#rows tr');
  const menu = async (name) => {
    await row.getByRole('button', { name: 'Mais opções' }).click();
    await page.locator('#row-menu').getByRole('button', { name }).click();
  };
  await row.getByText('<img src=x').waitFor();
  assert.equal(await row.locator('.proxy').textContent(), 'socks5://1.2.3.4:1080');
  assert.ok(!(await page.locator('#rows').textContent()).includes('segredo'));
  assert.deepEqual(profileManager.getAllProfiles()[0].tags, ['loja', 'teste']);

  await menu('Editar');
  await page.getByLabel('Nome', { exact: true }).fill('Loja 1');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await row.getByText('Loja 1').waitFor();
  assert.equal(profileManager.getAllProfiles()[0].proxy, 'socks5://1.2.3.4:1080:maria:segredo');

  // O endereço é inventado: sem isto, abrir seria recusado.
  proxyStore.recordSuccess(proxyStore.list()[0].id, { ip: '203.0.113.1', country: 'BR', timezone: 'America/Sao_Paulo', latencyMs: 1 });
  t.mock.method(proxyService, 'test', async (id) => proxyStore.get(id));
  await row.getByRole('button', { name: 'Abrir' }).click();
  await row.getByText('Aberto', { exact: true }).waitFor();
  await page.getByText('1 de 10', { exact: true }).waitFor();
  assert.ok(profileManager.getAllProfiles()[0].last_opened_at);
  await row.getByRole('button', { name: 'Mais opções' }).click();
  assert.ok(await page.locator('#row-menu').getByRole('button', { name: 'Apagar' }).isDisabled());
  await page.keyboard.press('Escape');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/lista.png` });
  await row.getByRole('button', { name: 'Fechar' }).click();
  await row.getByText('Fechado', { exact: true }).waitFor();

  await page.getByLabel('Buscar').fill('nada');
  await page.getByText('Nenhum perfil com essa busca').waitFor();
  await page.getByLabel('Buscar').fill('TESTE');
  await menu('Apagar');
  await page.getByText('Nenhum perfil ainda').waitFor();
  assert.equal(profileManager.countProfiles(), 0);
  assert.deepEqual(problems, []);
});

test('interface: grupos, tags, seleção, ações em massa e páginas', async (t) => {
  const { url, profileManager, browserLauncher } = await startTestBackend(t);
  for (let i = 1; i <= 23; i += 1) await profileManager.createProfile(`Perfil ${i}`, null, { tags: i === 1 ? ['vip'] : [] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  const rows = page.locator('#rows tr');
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const waitRows = (count) => page.waitForFunction((n) => document.querySelectorAll('#rows tr').length === n, count);
  const inGroup = (name) => profileManager.getAllProfiles().filter((p) => p.group_name === name).length;

  await page.goto(url);
  await waitRows(23);
  assert.equal(await rows.first().locator('.number').textContent(), '23');
  assert.ok(await page.locator('#bulk-open').isDisabled());

  await page.getByLabel('Perfis por página').selectOption('20');
  await waitRows(20);
  await click('Próxima página');
  await waitRows(3);
  await page.getByText('2 / 2').waitFor();

  await page.getByLabel('Selecionar todos desta página').check();
  await page.getByText('3 selecionados').waitFor();
  await click('Mudar de grupo');
  await page.getByLabel('Novo grupo').fill('Clientes');
  await click('Salvar');
  await page.locator('#rows .group', { hasText: 'Clientes' }).nth(2).waitFor();
  assert.equal(inGroup('Clientes'), 3);

  await click('Grupos');
  await page.locator('#summary-rows tr', { hasText: 'Clientes' }).getByRole('button', { name: 'Ver perfis' }).click();
  await waitRows(3);
  await page.getByLabel('Filtrar por grupo').selectOption({ label: 'Sem grupo' });
  await waitRows(20);
  await page.getByLabel('Filtrar por grupo').selectOption({ label: 'Todos os grupos' });

  await click('Tags');
  await click('Ver perfis');
  await waitRows(1);
  await page.locator('#clear-tag').click();
  await waitRows(20);

  // A seleção (perfis 1 a 3) continua valendo mesmo fora da página mostrada.
  await page.locator('#bulk-open').click();
  await click('Abrir todos mesmo assim'); // os três estão sem proxy: pergunta uma vez só
  await page.getByText('3 de 10', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.getElementById('bulk-close').disabled);
  await click('Fechar selecionados');
  await page.getByText('0 de 10', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.getElementById('bulk-delete').disabled);
  assert.equal(browserLauncher.openCount, 0);
  await click('Apagar selecionados');
  await page.getByText('Total: 20').waitFor();
  assert.equal(inGroup('Clientes'), 0);
  assert.equal(profileManager.countProfiles(), 20);

  await click('Lixeira');
  const trashed = page.locator('#trash-rows tr');
  await trashed.nth(2).waitFor();
  await page.getByText('30 dias', { exact: true }).first().waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/lixeira.png` });
  await trashed.first().getByRole('button', { name: 'Restaurar' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#trash-rows tr').length === 2);
  assert.equal(inGroup('Clientes'), 1);
  await trashed.first().getByRole('button', { name: 'Apagar de vez' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#trash-rows tr').length === 1);
  await click('Esvaziar lixeira');
  await page.getByText('A lixeira está vazia').waitFor();
  assert.equal(profileManager.countProfiles(), 21);
  assert.deepEqual(problems, []);
});
