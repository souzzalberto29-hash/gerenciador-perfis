import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { FRANCE, GERMANY, setRegion } from './autoRegion.js';
import { FAKE_LOOKUP, startFakeProxy } from './fakeProxies.js';
import { startTestBackend } from './helpers.js';

const readPage = () => ({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: navigator.language });

for (const type of ['http', 'socks5']) {
  test(`ponta a ponta: a página vê fuso, idioma e Accept-Language do proxy ${type}`, async (t) => {
    const fake = await startFakeProxy(t, { type, ...GERMANY });
    const { api, dir, profileManager, browserLauncher } = await startTestBackend(t, { ipLookupUrl: FAKE_LOOKUP, defaultLanguage: 'pt-BR' });
    const { id } = await profileManager.createProfile('A', fake.text);
    setRegion(dir, id);
    assert.equal((await api('POST', `/profiles/${id}/open`)).body.status, 'open');
    const page = browserLauncher.getContext(id).pages()[0];
    await page.goto('http://site.teste/');
    assert.deepEqual(await page.evaluate(readPage), { timezone: 'Europe/Berlin', language: 'de-DE' });
    const request = fake.requests.find((text) => /host: site\.teste/i.test(text));
    assert.match(request, /accept-language: de-DE/i);
  });
}

test('ponta a ponta: sem proxy, a página vê o fuso do PC e o idioma da configuração', async (t) => {
  const { api, dir, profileManager, browserLauncher } = await startTestBackend(t, { defaultLanguage: 'fr-FR' });
  const { id } = await profileManager.createProfile('A');
  setRegion(dir, id);
  assert.equal((await api('POST', `/profiles/${id}/open`)).body.status, 'open');
  const seen = await browserLauncher.getContext(id).pages()[0].evaluate(readPage);
  assert.deepEqual(seen, { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: 'fr-FR' });
});

test('tela: campos de fuso e idioma, e a pergunta quando o país muda', async (t) => {
  const fake = await startFakeProxy(t, GERMANY);
  const { api, url, dir, profileManager, proxyStore, browserLauncher } = await startTestBackend(t, {
    ipLookupUrl: FAKE_LOOKUP, browserEngine: { name: 'playwright' }, // o Clearcote exige download
  });
  await api('PUT', '/settings', { shared_ip: 'warn' }); // dois perfis dividem o proxy de propósito
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // Só a tela usa navegador de verdade: os perfis abrem de mentira, para poupar memória.
  t.mock.method(browserLauncher, 'open', async ({ id }) => { opened.push(id); return { profileId: id, status: 'open' }; });
  const opened = [];
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const questions = [];
  let answer = false;
  page.on('dialog', (dialog) => { questions.push(dialog.message()); return answer ? dialog.accept() : dialog.dismiss(); });
  const saved = [];
  page.on('request', (request) => { if (['POST', 'PUT'].includes(request.method()) && /\/profiles(\/[^/]+)?$/.test(request.url())) saved.push(request.postDataJSON()); });
  const save = async () => {
    await page.getByRole('button', { name: 'Salvar' }).click();
    await page.locator('#editor').waitFor({ state: 'hidden' });
    return saved.at(-1).fingerprint_config;
  };
  const rows = page.locator('#rows tr');
  const edit = async (name) => {
    await rows.filter({ hasText: name }).getByRole('button', { name: 'Mais opções' }).click();
    await page.locator('#row-menu').getByRole('button', { name: 'Editar' }).click();
  };

  await page.goto(url);
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  const [timezone, locale] = [page.getByLabel('Fuso'), page.getByLabel('Idioma')];
  for (const select of [timezone, locale]) assert.equal(await select.locator('option:checked').textContent(), 'Automático pelo proxy');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/fuso.png` });
  await page.getByLabel('Nome', { exact: true }).fill('Primeiro');
  await page.locator('#form').getByLabel('Proxy').fill(fake.text);
  assert.equal(await save(), undefined); // automático é o padrão: nada a enviar

  await rows.getByText('Primeiro', { exact: true }).waitFor();
  await edit('Primeiro');
  await timezone.selectOption('Asia/Tokyo');
  await locale.selectOption('ja-JP');
  assert.deepEqual(await save(), { timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
  await page.waitForFunction(() => !document.getElementById('editor').open);
  await edit('Primeiro');
  assert.deepEqual([await timezone.inputValue(), await locale.inputValue()], ['Asia/Tokyo', 'ja-JP']);
  await page.getByLabel('Anotações').fill('x');
  assert.equal(await save(), undefined); // salvar outro campo não mexe em fuso e idioma
  await edit('Primeiro');
  await timezone.selectOption('');
  assert.deepEqual(await save(), { timezoneId: null });

  // País mudou: não abre sem confirmar; com vários, pergunta e segue para os outros.
  const evil = '<img src=x onerror=alert(1)>';
  const other = await profileManager.createProfile(evil, fake.text);
  const free = await profileManager.createProfile('Livre');
  const [one] = profileManager.getAllProfiles().filter((p) => p.name === 'Primeiro');
  for (const { id } of [one, other, free]) setRegion(dir, id);
  await rows.nth(2).waitFor();
  const { proxy_id: proxyId } = one;
  proxyStore.recordSuccess(proxyId, { ip: '203.0.113.9', country: 'DE', timezone: 'Europe/Berlin', latencyMs: 1 });
  fake.reply = FRANCE;

  await rows.filter({ hasText: 'Primeiro' }).getByRole('button', { name: 'Abrir' }).click();
  await page.getByRole('button', { name: 'Abrir mesmo assim' }).click(); // o proxy também é do outro perfil
  await rows.filter({ hasText: 'Primeiro' }).getByRole('button', { name: 'Abrir' }).and(page.locator(':enabled')).waitFor();
  assert.match(questions[0], /^Primeiro: O país do proxy mudou de Alemanha \(DE\) para França \(FR\)/);
  assert.deepEqual(opened, []);

  await page.getByLabel('Selecionar todos desta página').check();
  await page.locator('#bulk-open').click();
  await page.getByRole('button', { name: 'Abrir todos mesmo assim' }).click();
  await page.waitForFunction(() => !document.getElementById('bulk-group').disabled);
  assert.equal(questions.length, 3); // "Primeiro" e o outro perfil do mesmo proxy
  assert.deepEqual(opened, [free.id]); // dizer não a um não impede os demais
  assert.ok(await page.locator('#message').isHidden());

  answer = true;
  await rows.filter({ hasText: 'Primeiro' }).getByRole('button', { name: 'Abrir' }).click();
  await page.getByRole('button', { name: 'Abrir mesmo assim' }).click(); // o proxy também é do outro perfil
  await page.waitForFunction(() => !document.querySelector('#rows button:disabled'));
  assert.deepEqual(opened, [free.id, one.id]);
  assert.equal(FRANCE.country_code, proxyStore.get(proxyId).accepted_country);
  assert.equal(await page.locator('img').count(), 0);
  assert.deepEqual(problems, []);
});
