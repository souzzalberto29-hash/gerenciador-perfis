import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { chromium } from 'playwright';
import { createUpdater } from '../electron/updater.js';
import { startFakeAccounts } from './fakeAccounts.js';
import { startTestBackend } from './helpers.js';

/** O electron-updater de mentira: só os eventos e as chamadas que usamos. */
function setup(t, { stopBackend = async () => {}, open = 0 } = {}) {
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const calls = [];
  const autoUpdater = Object.assign(new EventEmitter(), {
    checkForUpdates: async () => { calls.push('check'); },
    quitAndInstall: (...args) => calls.push(['install', ...args]),
  });
  const state = { open };
  const updates = createUpdater({
    autoUpdater,
    stopBackend: async () => { calls.push('stop'); await stopBackend(); },
    getOpenCount: () => state.open,
    restart: () => calls.push('restart'),
  });
  return { autoUpdater, updates, calls, state };
}

test('avisa só depois de baixar, e uma versão mais nova toma o lugar', (t) => {
  const { autoUpdater, updates } = setup(t);
  const version = () => updates.describe().version;
  assert.equal(version(), null);
  assert.throws(() => updates.install(), { code: 'UPDATE_NOT_READY' });

  autoUpdater.emit('update-available', { version: '1.0.5' });
  assert.equal(version(), null);
  autoUpdater.emit('update-downloaded', { version: '1.0.5' });
  assert.equal(version(), '1.0.5');

  // A conferência seguinte acha a mesma versão, ou fica sem internet: o aviso continua.
  autoUpdater.emit('update-available', { version: '1.0.5' });
  autoUpdater.emit('error', new Error('sem internet'));
  assert.equal(version(), '1.0.5');

  autoUpdater.emit('update-available', { version: '1.0.6' });
  assert.equal(version(), null);
  autoUpdater.emit('update-downloaded', { version: '1.0.6' });
  assert.equal(version(), '1.0.6');
});

test('confere ao abrir e a cada 15 minutos, até mandar instalar', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { autoUpdater, updates, calls } = setup(t);
  updates.start();
  assert.deepEqual(calls, ['check']);
  t.mock.timers.tick(15 * 60 * 1000);
  assert.deepEqual(calls, ['check', 'check']);
  autoUpdater.emit('update-downloaded', { version: '1.0.5' });
  updates.install();
  t.mock.timers.tick(60 * 60 * 1000);
  await turn();
  assert.deepEqual(calls, ['check', 'check', 'stop', ['install', true, true]]);
});

test('fecha tudo antes de instalar, uma vez só, mesmo se algo falhar ao fechar', async (t) => {
  const { autoUpdater, updates, calls } = setup(t, { stopBackend: async () => { throw new Error('travou'); } });
  autoUpdater.emit('update-downloaded', { version: '1.0.5' });
  updates.install();
  updates.install();
  assert.deepEqual(calls, []); // a resposta sai antes de o programa começar a fechar
  assert.equal(updates.describe().installing, true);
  autoUpdater.emit('error', new Error('conferência antiga')); // o instalador ainda não foi chamado
  await turn();
  await turn();
  assert.deepEqual(calls, ['stop', ['install', true, true]]);

  autoUpdater.emit('error', new Error('instalador bloqueado'));
  assert.equal(calls.at(-1), 'restart');
});

test('fora do aplicativo não há versão para instalar', async (t) => {
  const { api } = await startTestBackend(t);
  assert.deepEqual((await api('GET', '/update')).body, { version: null, installing: false, open: 0 });
  assert.equal((await api('POST', '/update/install')).status, 404);
  assert.equal((await api('POST', '/update/install', undefined, { origin: 'https://mau.com' })).status, 403);
});

test('a faixa aparece com o programa aberto, em todas as telas, e instala com um clique', async (t) => {
  const { autoUpdater, updates, calls, state } = setup(t, { open: 2 });
  const { url } = await startTestBackend(t, { updates });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const questions = [];
  let answer = false;
  page.on('dialog', (dialog) => { questions.push(dialog.message()); return answer ? dialog.accept() : dialog.dismiss(); });
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const install = page.getByRole('button', { name: 'Instalar agora' });

  await page.clock.install();
  await page.goto(url);
  await page.getByRole('button', { name: 'Backup' }).waitFor();
  const layout = () => page.evaluate(() => ['aside', 'main:not([hidden])'].map((s) => {
    const { top, bottom } = document.querySelector(s).getBoundingClientRect();
    return [Math.round(top), Math.round(bottom)];
  }));
  assert.deepEqual(await layout(), [[0, 820], [14, 806]]); // sem aviso, nada muda na tela
  assert.equal(await install.isVisible(), false);

  // Sai uma versão com o programa já aberto: ninguém recarrega nada.
  autoUpdater.emit('update-downloaded', { version: '1.0.5' });
  await page.clock.runFor(16000);
  await page.getByText('a 1.0.5 está pronta para instalar').waitFor();
  for (const name of ['Perfis', 'Proxies', 'Backup']) {
    await page.locator('nav').getByRole('button', { name }).click();
    assert.ok(await install.isVisible(), name);
  }
  const [aside, main] = await layout();
  assert.ok(aside[0] > 30 && aside[1] === 820 && main[1] === 806, JSON.stringify([aside, main]));
  await shot('versao-nova');
  await page.setViewportSize({ width: 560, height: 420 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight));
  await shot('versao-nova-estreita');
  await page.setViewportSize({ width: 1320, height: 820 });

  await install.click(); // com perfis abertos, pergunta antes; "Cancelar" não faz nada
  await page.waitForFunction(() => !document.querySelector('#update button').disabled);
  assert.deepEqual(questions, ['Instalar fecha os 2 perfis abertos. Os logins ficam salvos. Instalar agora?']);
  assert.deepEqual(calls, []);

  answer = true;
  await install.click();
  await page.getByText('O programa vai fechar e abrir de novo sozinho').waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#updating').isVisible());
  await shot('versao-nova-instalando');
  assert.deepEqual(calls, ['stop', ['install', true, true]]);
  assert.equal(state.open, 2);
  assert.deepEqual(problems, []);
});

test('quem ainda não entrou na conta também recebe o aviso', async (t) => {
  const { autoUpdater, updates, calls } = setup(t);
  const fake = await startFakeAccounts(t);
  const { url } = await startTestBackend(t, { updates, account: fake.account });
  autoUpdater.emit('update-downloaded', { version: '1.0.5' });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  await page.goto(`${url}/entrar.html`);
  await page.getByText('a 1.0.5 está pronta para instalar').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/versao-nova-entrar.png` });
  await page.getByRole('button', { name: 'Instalar agora' }).click(); // sem perfil aberto, não pergunta
  await page.getByText('O programa vai fechar e abrir de novo sozinho').waitFor();
  assert.deepEqual(calls, ['stop', ['install', true, true]]);
});
