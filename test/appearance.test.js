import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { Appearance, APPEARANCE_FILE } from '../src/core/Appearance.js';
import { startFakeAccounts } from './fakeAccounts.js';
import { startTestBackend } from './helpers.js';

const DEFAULT = { theme: 'light' };

/** Contraste entre duas cores do style.css, pela conta da WCAG. */
function contrast([front, back]) {
  const probe = document.createElement('i');
  probe.hidden = true;
  document.body.append(probe);
  const light = (name) => {
    probe.style.color = `var(--${name})`;
    const [r, g, b] = getComputedStyle(probe).color.match(/[\d.]+/g).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [low, high] = [light(front), light(back)].sort((a, b) => a - b);
  probe.remove();
  return (high + 0.05) / (low + 0.05);
}

test('aparência: começa clara, aceita só o que existe e fica guardada', async (t) => {
  const seen = [];
  const { api, dir, url } = await startTestBackend(t, { onAppearance: (value) => seen.push(value) });
  const script = async () => (await fetch(`${url}/appearance.js`)).text();
  assert.match(await script(), /"theme":"light"/);
  for (const body of [{ theme: 'roxo' }, {}, { theme: null }]) {
    assert.equal((await api('PUT', '/appearance', body)).status, 400);
  }
  assert.deepEqual((await api('PUT', '/appearance', { theme: 'dark' })).body, { theme: 'dark' });
  assert.match(await script(), /"theme":"dark"/);
  // O aplicativo pinta a barra da janela ao ligar e a cada troca.
  assert.deepEqual(seen, [DEFAULT, { theme: 'dark' }]);
  assert.deepEqual(new Appearance(dir).get(), { theme: 'dark' });
  t.mock.method(console, 'error', () => {});
  await fs.writeFile(path.join(dir, APPEARANCE_FILE), '{ruim');
  assert.deepEqual(new Appearance(dir).get(), DEFAULT);
});

test('tela: o tema muda na hora, e os textos dão para ler nos dois', async (t) => {
  const { url } = await startTestBackend(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 }, colorScheme: 'dark' }); // Windows escuro
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const [LIGHT, DARK] = ['rgb(244, 246, 251)', 'rgb(18, 21, 29)'];

  await page.goto(url);
  assert.equal(await background(), LIGHT); // claro mesmo com o Windows escuro
  await page.getByRole('button', { name: 'Tema' }).click();
  const dialog = page.locator('#appearance');
  const choose = async (label) => {
    await Promise.all([page.waitForResponse((r) => r.url().endsWith('/appearance')), dialog.getByLabel(label, { exact: true }).check()]);
    await dialog.locator('label:has(:checked)').getByText(label, { exact: true }).waitFor();
  };
  await choose('Igual ao Windows');
  assert.equal(await background(), DARK);

  const pairs = [['on-accent', 'accent'], ['accent', 'panel'], ['accent', 'accent-soft'], ['text', 'accent-soft'], ['muted', 'accent-soft'], ['danger', 'accent-soft'], ['danger', 'panel']];
  const weak = [];
  for (const theme of ['Claro', 'Escuro']) {
    await choose(theme);
    assert.equal(await background(), theme === 'Claro' ? LIGHT : DARK);
    await shot(`tema-${theme}`);
    for (const pair of pairs) {
      const ratio = await page.evaluate(contrast, pair);
      if (ratio < 4.5) weak.push(`${theme} ${pair.join(' em ')}: ${ratio.toFixed(2)}`);
    }
  }
  assert.deepEqual(weak, []);

  // Ao abrir de novo, a página já nasce com a escolha.
  await page.reload();
  assert.deepEqual(await page.evaluate(() => ({ ...document.documentElement.dataset })), { theme: 'dark' });

  // Sem conseguir guardar: avisa e volta ao que estava.
  await page.getByRole('button', { name: 'Tema' }).click();
  await page.route('**/appearance', (route) => route.abort());
  await dialog.getByText('Claro', { exact: true }).click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await dialog.getByLabel('Escuro', { exact: true }).isChecked(), true);
  assert.equal(await background(), DARK);
  await dialog.getByRole('button', { name: 'Pronto' }).click();
  assert.equal(await dialog.isVisible(), false);
  assert.deepEqual(problems, []);
});

test('tela de entrar: usa o mesmo tema, antes do login', async (t) => {
  const accounts = await startFakeAccounts(t);
  const { url, api } = await startTestBackend(t, { account: accounts.account });
  assert.equal((await api('PUT', '/appearance', { theme: 'dark' })).status, 200);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`${url}/entrar.html`);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(18, 21, 29)');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/tema-entrar.png` });
});
