import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright';
import { TAG_COLORS, tagColors } from '../public/tagColors.js';
import { startTestBackend } from './helpers.js';

const byName = (profileManager) => Object.fromEntries([...profileManager.getAllProfiles(), ...profileManager.getTrash()]
  .map((p) => [p.name, [p.group_name, p.tags]]));

test('grupos: cria, troca os perfis, renomeia e apaga, sem mexer no resto', async (t) => {
  const { api, profileManager } = await startTestBackend(t);
  const [a, b, c, d] = await Promise.all(['A', 'B', 'C', 'D'].map((name) => profileManager.createProfile(name, null, { tags: ['x'], notes: 'n' })));
  const put = (body) => api('PUT', '/labels', { kind: 'group', ...body });

  assert.deepEqual((await put({ to: ' Loja ', profile_ids: [a.id, b.id, c.id] })).body, { changed: 3 });
  profileManager.trashProfile(c.id);
  const untouched = profileManager.getProfileById(d.id);
  assert.deepEqual((await put({ from: 'Loja', to: 'Cliente', profile_ids: [b.id] })).body, { changed: 3 });
  assert.deepEqual(byName(profileManager), { A: ['', ['x']], B: ['Cliente', ['x']], C: ['Cliente', ['x']], D: ['', ['x']] });
  assert.deepEqual(profileManager.getProfileById(d.id), untouched); // quem não mudou fica igual, até a data

  // Sem a lista de perfis, só troca o nome. Mudar só a maiúscula pode.
  assert.equal((await put({ from: 'Cliente', to: 'CLIENTE' })).body.changed, 2);
  assert.equal((await put({ to: 'Outro', profile_ids: [a.id, b.id] })).body.changed, 2); // B sai de CLIENTE
  assert.equal(profileManager.getProfileById(b.id).group_name, 'Outro');
  assert.equal(profileManager.getProfileById(b.id).notes, 'n');
  assert.equal((await put({ from: 'Outro' })).body.changed, 2);
  assert.equal(profileManager.countProfiles(), 3);
  assert.equal(profileManager.getProfileById(a.id).group_name, '');
});

test('tags: as outras tags do perfil ficam, na mesma ordem', async (t) => {
  const { api, profileManager } = await startTestBackend(t);
  const a = await profileManager.createProfile('A', null, { tags: ['um', 'dois', 'três'], group_name: 'G' });
  const b = await profileManager.createProfile('B');
  const put = (body) => api('PUT', '/labels', { kind: 'tag', ...body });
  await put({ from: 'dois', to: 'novo', profile_ids: [a.id, b.id] });
  assert.deepEqual(byName(profileManager), { A: ['G', ['um', 'novo', 'três']], B: ['', ['novo']] });
  await put({ from: 'novo' });
  assert.deepEqual(byName(profileManager), { A: ['G', ['um', 'três']], B: ['', []] });
});

test('grupos e tags: recusa o que não faz sentido, e aí ninguém muda', async (t) => {
  const { api, profileManager, backupService } = await startTestBackend(t);
  const a = await profileManager.createProfile('A', null, { group_name: 'Loja', tags: ['vip'] });
  const b = await profileManager.createProfile('B', null, { group_name: 'Outro' });
  const before = byName(profileManager);
  const refuse = async (body, status, message) => {
    const answer = await api('PUT', '/labels', body);
    assert.equal(answer.status, status, JSON.stringify(body));
    if (message) assert.match(answer.body.error.message, message);
  };
  await refuse(undefined, 400);
  await refuse({ kind: 'cor', to: 'x', profile_ids: [a.id] }, 400);
  await refuse({ kind: 'toString', to: 'x', profile_ids: [a.id] }, 400);
  await refuse({ kind: 'group' }, 400);
  await refuse({ kind: 'group', to: '  ', profile_ids: [a.id] }, 400, /Escreva o nome/);
  await refuse({ kind: 'group', to: 'Novo' }, 400, /pelo menos um perfil/);
  await refuse({ kind: 'group', from: 'Loja', to: 'Loja', profile_ids: [] }, 400, /pelo menos um perfil/);
  await refuse({ kind: 'group', to: 'Novo', profile_ids: 'a' }, 400);
  await refuse({ kind: 'group', to: 'Novo', profile_ids: [a.id, 'nao-existe'] }, 404);
  await refuse({ kind: 'group', from: 'Sumiu', to: 'Novo' }, 404);
  await refuse({ kind: 'group', from: 'Loja', to: 'outro' }, 409, /Já existe um grupo com o nome "Outro"/);
  await refuse({ kind: 'tag', to: 'VIP', profile_ids: [b.id] }, 409, /Já existe uma tag/);
  await refuse({ kind: 'tag', to: 'a, b', profile_ids: [b.id] }, 400, /vírgula/);
  t.mock.method(backupService, 'assertNotRestoring', (id) => { if (id === a.id) throw Object.assign(new Error('restaurando'), { status: 409 }); });
  assert.notEqual((await api('PUT', '/labels', { kind: 'group', to: 'Novo', profile_ids: [b.id, a.id] })).status, 200);
  assert.deepEqual(byName(profileManager), before);
});

test('cor da tag: não repete até 8, não depende da ordem e dá para ler nos dois temas', () => {
  const names = ['a', 'b', 'c', 'i', 'q', 'y', 'VIP', 'aquecendo'];
  const colors = tagColors(names);
  assert.equal(new Set(colors.values()).size, 8);
  assert.deepEqual(tagColors([...names].reverse()), colors);
  assert.ok([...tagColors([...names, 'x1', 'x2']).values()].every((color) => color >= 0 && color < 8));

  const light = (hex) => hex.match(/../g).map((c) => parseInt(c, 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const rules = [...readFileSync(new URL('../public/style.css', import.meta.url), 'utf8')
    .matchAll(/\.tag\[data-color.*?light-dark\(#(\w+), #(\w+)\).*?light-dark\(#(\w+), #(\w+)\)/g)];
  assert.equal(rules.length, TAG_COLORS);
  for (const [rule, back, backDark, text, textDark] of rules) {
    for (const pair of [[back, text], [backDark, textDark]]) {
      const [low, high] = pair.map(light).sort((x, y) => x - y);
      assert.ok((high + 0.05) / (low + 0.05) >= 4.5, rule);
    }
  }
});

test('tela: criar, editar e apagar grupo e tag', async (t) => {
  const { url, profileManager } = await startTestBackend(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const questions = [];
  page.on('dialog', (dialog) => { questions.push(dialog.message()); dialog.accept(); });
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click();
  const tabs = page.locator('.tabs');
  const editor = page.locator('#label-editor');
  const line = (text) => page.locator('#summary-rows tr').filter({ hasText: text });

  await page.goto(url);
  await click('Grupos', tabs);
  await page.getByText('Crie um perfil primeiro').waitFor();
  assert.ok(await page.locator('#new-label').isDisabled());
  const evil = '<img src=x onerror=alert(1)>';
  for (const name of [evil, 'Loja', 'Anúncios']) await profileManager.createProfile(name);
  await page.getByText('Nenhum grupo ainda').waitFor();
  await shot('grupos-vazio');

  await click('Novo grupo');
  await editor.getByLabel('Nome do grupo').fill('Cliente João');
  await click('Salvar', editor);
  await editor.getByText('Escolha pelo menos um perfil').waitFor();
  await editor.getByLabel('2. Loja').check();
  await editor.getByLabel(evil).check();
  await shot('grupos-novo');
  await click('Salvar', editor);
  await line('Cliente João').getByText('2', { exact: true }).waitFor();
  await line('Sem grupo').waitFor();
  assert.equal(await line('Sem grupo').getByRole('button', { name: 'Mais opções' }).count(), 0);
  await shot('grupos-lista');

  // Renomear com a lista filtrada por ele: o filtro acompanha.
  await click('Ver perfis', line('Cliente João'));
  await page.getByText('Total: 2').waitFor();
  await click('Grupos', tabs);
  await click('Mais opções', line('Cliente João'));
  await click('Editar', page.locator('#label-menu'));
  await editor.getByLabel('Nome do grupo').fill(evil);
  await editor.getByLabel('2. Loja').uncheck();
  await click('Salvar', editor);
  await line(evil).waitFor();
  await click('Perfis', tabs);
  await page.getByText('Total: 1').waitFor();

  await click('Grupos', tabs);
  await click('Mais opções', line(evil));
  await click('Apagar', page.locator('#label-menu'));
  await page.getByText('Nenhum grupo ainda').waitFor();
  assert.match(questions[0], /Os perfis dele continuam/);
  await click('Perfis', tabs);
  await page.getByText('Total: 3').waitFor();

  await click('Tags', tabs);
  await page.getByText('Nenhuma tag ainda').waitFor();
  await click('Nova tag');
  await editor.getByLabel('Nome da tag').fill('aquecendo');
  await editor.getByLabel('3. Anúncios').check();
  await click('Salvar', editor);
  await line('aquecendo').waitFor();
  await shot('tags-lista');
  assert.equal(await page.locator('#summary-rows tr').count(), 1);

  // Na lista de perfis, cada tag é uma etiqueta colorida. A cor é a mesma nas duas abas.
  const inTab = await line('aquecendo').locator('.tag').getAttribute('data-color');
  const [{ id }] = profileManager.getAllProfiles().filter((p) => p.name === 'Loja');
  await profileManager.updateProfile(id, { tags: ['bloqueada', evil, 'VIP'] });
  await click('Perfis', tabs);
  const badges = (text) => page.locator('#rows tr').filter({ hasText: text }).locator('.tag');
  await badges('Loja').nth(2).waitFor();
  assert.deepEqual(await badges('Loja').allTextContents(), ['bloqueada', evil, 'VIP']);
  const shown = await page.locator('#rows .tag').evaluateAll((all) => all.map((el) => getComputedStyle(el).backgroundColor));
  assert.equal(new Set(shown).size, 4, 'cada tag com a sua cor');
  assert.match(inTab, /^[0-7]$/);
  await shot('perfis-tags');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await shot('perfis-tags-escuro');
  await click('Tags', tabs);
  await shot('tags-coloridas');
  const both = await line('aquecendo').locator('.tag').getAttribute('data-color');
  await click('Perfis', tabs);
  assert.equal(await badges('Anúncios').getAttribute('data-color'), both);
  assert.equal(await page.locator('img').count(), 0);
  assert.equal(profileManager.countProfiles(), 3);
  assert.deepEqual(problems, []);
});
