import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { put, setup } from './backupHelpers.js';

test('interface: backup, pasta, restaurar e desfazer', async (t) => {
  const { url, service, profileManager, browserLauncher, add, dest, outside } = await setup(t);
  const a = await add('<img src=x onerror=alert(1)>');
  const b = await add('Loja 2');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  const questions = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('dialog', (dialog) => { questions.push(dialog.message()); return dialog.accept(); });
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

  await page.goto(url);
  await page.getByRole('button', { name: 'Backup', exact: true }).click();
  await page.getByText('Nenhum backup ainda').waitFor();
  await page.getByText('Os logins só voltam neste PC').waitFor();
  await page.getByText('Não compartilhe a pasta do backup').waitFor();
  await page.getByText('mesmo disco dos perfis').waitFor();
  await shot('backup-vazio');

  const open = t.mock.method(browserLauncher, 'isOpen', (id) => id === a.id);
  const rows = page.locator('#backup-rows tr');
  await page.getByRole('button', { name: 'Fazer backup agora' }).click();
  await rows.nth(0).waitFor();
  await rows.locator('summary').click();
  await rows.getByText('estava aberto, ainda sem cópia').waitFor();
  open.mock.restore();
  await page.getByRole('button', { name: 'Fazer backup agora' }).click();
  await rows.nth(1).waitFor();
  await rows.first().getByText('Nenhum').waitFor();
  assert.notEqual(await page.locator('#backup-last').textContent(), 'Nunca');

  await page.getByRole('button', { name: 'Pasta e opções' }).click();
  assert.equal(await page.getByLabel('Pasta do backup').inputValue(), dest);
  assert.ok(await page.locator('#backup-pick').isHidden());
  await page.getByLabel('Pasta do backup').fill('sem caminho');
  await page.locator('#backup-form').getByRole('button', { name: 'Salvar' }).click();
  await page.getByText('Escreva o caminho completo').waitFor();
  await shot('backup-opcoes');
  await page.getByLabel('Pasta do backup').fill(dest);
  await page.getByLabel('Quantos backups guardar').fill('5');
  await page.locator('#backup-form').getByRole('button', { name: 'Salvar' }).click();
  await page.locator('#backup-editor').waitFor({ state: 'hidden' });
  assert.equal((await service.status()).keep, 5);

  await put(b.userDataDir, { 'Default/Network/Cookies': 'login de hoje' });
  profileManager.trashProfile(a.id);
  await profileManager.deleteProfile(a.id);
  await rows.first().getByRole('button', { name: 'Restaurar' }).click();
  await page.locator('#restore-rows').getByText('Não existe mais').waitFor();
  await shot('backup-restaurar');
  await page.getByRole('button', { name: 'Restaurar os que faltam' }).click();
  await page.getByText('1 perfil restaurado.').waitFor();
  await page.getByText('1 perfil ainda existe e não foi alterado.').waitFor();
  assert.equal(profileManager.countProfiles(), 2);

  await rows.first().getByRole('button', { name: 'Restaurar' }).click();
  await page.locator('#restore-search').fill('loja 2');
  const before = questions.length;
  await page.locator('#restore-rows').getByRole('button', { name: 'Restaurar' }).click();
  await page.locator('#undo-rows').getByText('Loja 2').waitFor();
  assert.match(questions[before], /ainda existe/);
  await shot('backup-pronto');
  await page.locator('#undo-rows').getByRole('button', { name: 'Desfazer' }).click();
  await page.waitForFunction(() => document.querySelector('#backup-result').hidden);
  assert.equal(await fs.readFile(path.join(b.userDataDir, 'Default/Network/Cookies'), 'utf8'), 'login de hoje');

  await fs.rename(dest, path.join(outside, 'desligado'));
  await page.getByText('ligue o HD').waitFor();
  await shot('backup-sem-hd');
  await fs.rename(path.join(outside, 'desligado'), dest);
  assert.deepEqual(problems, []);
});
