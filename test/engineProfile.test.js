import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { loadConfig } from '../src/config.js';
import { BrowserLauncher } from '../src/core/BrowserLauncher.js';
import { createEngineCatalog } from '../src/engine/catalog.js';
import { EngineInstaller } from '../src/engine/EngineInstaller.js';
import { ManualEngine } from '../src/engine/ManualEngine.js';
import { RELEASE } from '../src/engine/release.js';
import { isOutdated, OUTDATED_MAJORS, readProgramVersion } from '../src/engine/version.js';
import { startTestBackend } from './helpers.js';

const windowsOnly = process.platform !== 'win32';
const VERSION = RELEASE.version;
const MAJOR = Number(VERSION.split('.')[0]);

async function tempDir(t, name = 'motor-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), name));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
}

/** Um zip com a forma do verdadeiro, servido por HTTP. `respond` troca a resposta. */
async function fakeRelease(t, { files = ['chrome.exe', 'chrome.dll', `${VERSION}.manifest`], respond } = {}) {
  const dir = await tempDir(t, 'motor-zip-');
  await fs.mkdir(path.join(dir, 'conteudo'));
  for (const file of files) await fs.writeFile(path.join(dir, 'conteudo', file), 'x');
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  execFileSync(tar, ['-a', '-cf', 'motor.zip', '-C', 'conteudo', ...files], { cwd: dir });
  const zip = await fs.readFile(path.join(dir, 'motor.zip'));
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (respond) respond(res, zip);
    else res.end(zip);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return {
    requests,
    release: {
      version: VERSION, url: `http://127.0.0.1:${server.address().port}/motor.zip`,
      sha256: createHash('sha256').update(zip).digest('hex'), size: zip.length,
    },
  };
}

async function finished(getStatus) {
  const deadline = Date.now() + 30000;
  for (;;) {
    const status = await getStatus();
    if (status.state === 'idle') return status;
    assert.ok(Date.now() < deadline, 'o download não terminou');
    await sleep(20);
  }
}

const quiet = (t) => { for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {}); };

test('perfil: criar, alterar, exportar e importar com o navegador; valor desconhecido é recusado', async (t) => {
  const { api, profileManager } = await startTestBackend(t);
  assert.equal((await api('POST', '/profiles', { name: 'A' })).body.engine, 'playwright');
  const { body: created } = await api('POST', '/profiles', { name: 'B', engine: 'clearcote' });
  assert.deepEqual([created.engine, created.engine_version], ['clearcote', null]);

  // Outro campo não mexe no navegador.
  assert.equal((await api('PUT', `/profiles/${created.id}`, { name: 'B2' })).body.engine, 'clearcote');
  assert.equal((await api('PUT', `/profiles/${created.id}`, { engine: 'playwright' })).body.engine, 'playwright');
  await api('PUT', `/profiles/${created.id}`, { engine: 'clearcote' });

  for (const engine of ['outro', 'chromium-manual', '', null, 5, ['playwright']]) {
    for (const res of [await api('POST', '/profiles', { name: 'C', engine }), await api('PUT', `/profiles/${created.id}`, { engine })]) {
      assert.equal(res.status, 400);
      assert.match(res.body.error.message, /engine desconhecido: use playwright ou clearcote/);
    }
  }
  assert.equal(profileManager.countProfiles(), 2);

  profileManager.recordOpened(created.id, VERSION);
  const exported = profileManager.exportProfile(created.id);
  assert.deepEqual([exported.engine, exported.engine_version], ['clearcote', VERSION]);
  const copy = await profileManager.importProfile(exported);
  assert.deepEqual([copy.engine, copy.engine_version], ['clearcote', null]); // a pasta é nova
  const { engine, ...old } = exported; // arquivo exportado por uma versão anterior
  assert.equal((await profileManager.importProfile(old)).engine, 'playwright');
  await assert.rejects(profileManager.importProfile({ ...exported, engine: 'outro' }), { code: 'VALIDATION_ERROR' });
});

test('perfil: abre no navegador dele, grava a versão e não troca com ele aberto', async (t) => {
  const { api, profileManager } = await startTestBackend(t);
  const { id } = await profileManager.createProfile('Aberto');
  const opened = await api('POST', `/profiles/${id}/open`);
  assert.equal(opened.status, 200);
  const { engine_version: version } = profileManager.getProfileById(id);
  assert.match(version, /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(opened.body.engineVersion, version);

  const refused = await api('PUT', `/profiles/${id}`, { engine: 'clearcote', name: 'Outro' });
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'PROFILE_OPEN']);
  assert.equal(profileManager.getProfileById(id).name, 'Aberto'); // nada foi salvo pela metade
  assert.equal((await api('PUT', `/profiles/${id}`, { engine: 'playwright', name: 'Mesmo' })).status, 200);
  await api('POST', `/profiles/${id}/close`);
  assert.equal((await api('PUT', `/profiles/${id}`, { engine: 'clearcote' })).status, 200);

  const missing = await api('POST', `/profiles/${id}/open`);
  assert.deepEqual([missing.status, missing.body.error.code], [409, windowsOnly ? 'ENGINE_UNSUPPORTED' : 'ENGINE_NOT_INSTALLED']);
  assert.equal(profileManager.getProfileById(id).engine_version, version);
});

test('launcher: pede o motor pelo nome; sem catálogo, não abre no navegador errado', async (t) => {
  quiet(t);
  const asked = [];
  const session = { context: null, version: '1.2.3.4', closed: new Promise(() => {}), close: async () => ({ clean: true }) };
  const launcher = new BrowserLauncher({ getEngine: async (name) => { asked.push(name); return { name, launch: async () => session }; } });
  assert.equal((await launcher.open({ id: 'a', engine: 'clearcote' })).engineVersion, '1.2.3.4');
  await launcher.open({ id: 'b', engine: 'playwright' });
  assert.deepEqual(asked, ['clearcote', 'playwright']);
  await launcher.closeAll();

  const script = new BrowserLauncher();
  await assert.rejects(script.open({ id: 'a', engine: 'clearcote' }), { code: 'ENGINE_UNAVAILABLE' });
  assert.equal(script.isOpen('a'), false);
});

test('BROWSER_ENGINE_PATH dispensa o download, com qualquer BROWSER_ENGINE', async (t) => {
  const installer = new EngineInstaller({ dir: await tempDir(t) });
  const catalog = (env) => createEngineCatalog({ configured: loadConfig(env).browserEngine, installer, platform: 'win32' });
  const plain = catalog({});
  assert.equal((await plain.status()).installed, false);
  await assert.rejects(plain.get('clearcote'), { code: 'ENGINE_NOT_INSTALLED' });

  const local = catalog({ BROWSER_ENGINE_PATH: process.execPath });
  assert.equal(local.defaultEngine, 'playwright');
  assert.equal((await local.get('clearcote')).name, 'clearcote');
  assert.equal((await local.get('playwright')).name, 'playwright');
  const status = await local.download(); // já existe: não baixa nada
  assert.deepEqual([status.installed, status.state], [true, 'idle']);

  assert.equal(catalog({ BROWSER_ENGINE: 'clearcote', BROWSER_ENGINE_PATH: process.execPath }).defaultEngine, 'clearcote');
  const manual = catalog({ BROWSER_ENGINE: 'chromium-manual', BROWSER_ENGINE_PATH: process.execPath });
  assert.equal((await manual.get('playwright')).name, 'chromium-manual');
  await assert.rejects(manual.get('clearcote'), { code: 'ENGINE_NOT_INSTALLED' });
});

test('recomendado: só na tela, só no Windows, e BROWSER_ENGINE manda', async (t) => {
  const installer = new EngineInstaller({ dir: await tempDir(t) });
  const choice = async (env, platform) => {
    const catalog = createEngineCatalog({ configured: loadConfig(env).browserEngine, installer, platform });
    const status = await catalog.status();
    return [status.recommended_engine, status.default_engine, status.available];
  };
  const path_ = { BROWSER_ENGINE_PATH: process.execPath };
  assert.deepEqual(await choice({}, 'win32'), ['clearcote', 'playwright', true]);
  assert.deepEqual(await choice(path_, 'win32'), ['clearcote', 'playwright', true]);
  assert.deepEqual(await choice({ BROWSER_ENGINE: 'playwright' }, 'win32'), [null, 'playwright', true]);
  assert.deepEqual(await choice({ BROWSER_ENGINE: 'chromium-manual', ...path_ }, 'win32'), [null, 'playwright', true]);
  assert.deepEqual(await choice({ BROWSER_ENGINE: 'clearcote', ...path_ }, 'win32'), [null, 'clearcote', true]);
  assert.deepEqual(await choice({}, 'linux'), [null, 'playwright', false]);
  const linux = createEngineCatalog({ installer, platform: 'linux' });
  await assert.rejects(linux.get('clearcote'), { code: 'ENGINE_UNSUPPORTED' });
});

test('aviso de versão: compara com o Chromium do programa, sem internet', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('não pode consultar a internet'));
  assert.match(await readProgramVersion(), /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(isOutdated(VERSION, `${MAJOR + OUTDATED_MAJORS - 1}.0.1.1`), false);
  assert.equal(isOutdated(VERSION, `${MAJOR + OUTDATED_MAJORS}.0.1.1`), true);
  assert.equal(isOutdated(VERSION, null), false);
  const installer = new EngineInstaller({ dir: await tempDir(t) });
  const status = await createEngineCatalog({ installer, programVersion: '170.0.1.1' }).status();
  assert.deepEqual([status.version, status.program_version, status.outdated], [VERSION, '170.0.1.1', true]);

  // Com BROWSER_ENGINE_PATH, vale a versão do motor usado, e não a do que seria baixado.
  const dir = await tempDir(t);
  await fs.writeFile(path.join(dir, '169.0.1.1.manifest'), '');
  const local = createEngineCatalog({ configured: { executablePath: path.join(dir, 'chrome.exe') }, installer, programVersion: '170.0.1.1' });
  assert.deepEqual([(await local.status()).version, (await local.status()).outdated], ['169.0.1.1', false]);
});

test('a versão, o hash e o endereço são os do README', async () => {
  const readme = await fs.readFile(new URL('../src/engine/README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(`\`${RELEASE.sha256}\``));
  assert.ok(readme.includes(path.posix.basename(RELEASE.url)));
  assert.ok(RELEASE.url.startsWith(`https://github.com/clearcotelabs/clearcote-browser/releases/download/`));
  assert.ok(RELEASE.url.includes(RELEASE.version));
});

test('download pela API: uma vez só, conferido, e a pasta aparece pronta', { skip: windowsOnly }, async (t) => {
  const { release, requests } = await fakeRelease(t);
  const { api, dir } = await startTestBackend(t, { engineRelease: release });
  const before = (await api('GET', '/engine')).body;
  assert.deepEqual([before.installed, before.state, before.default_engine, before.recommended_engine], [false, 'idle', 'playwright', 'clearcote']);

  const started = await Promise.all([api('POST', '/engine/download'), api('POST', '/engine/download')]);
  assert.deepEqual(started.map((res) => res.status), [202, 202]);
  const done = await finished(async () => (await api('GET', '/engine')).body);
  assert.deepEqual([done.installed, done.error, done.received_bytes], [true, null, release.size]);
  assert.deepEqual(await fs.readdir(path.join(dir, 'engines')), [`clearcote-${VERSION}`]); // sem restos
  await api('POST', '/engine/download');
  assert.equal(requests.length, 1);
});

test('download: nome de usuário com acento, e motor estragado é trocado', { skip: windowsOnly }, async (t) => {
  quiet(t);
  const { release } = await fakeRelease(t);
  const dir = path.join(await tempDir(t), 'João da Conceição 日本', 'engines');
  const installer = new EngineInstaller({ dir, release });
  await installer.start();
  assert.equal((await finished(() => installer.status())).error, null);
  const exe = await installer.executablePath();
  await fs.rm(path.join(path.dirname(exe), 'chrome.dll')); // como faria um antivírus
  assert.equal(await installer.executablePath(), null);
  await installer.start();
  await finished(() => installer.status());
  assert.equal(await installer.executablePath(), exe);
});

test('download que falha não deixa nada para trás e pode ser repetido', { skip: windowsOnly }, async (t) => {
  quiet(t);
  const cases = [
    ['hash diferente', { respond: (res, zip) => res.end(Buffer.alloc(zip.length)) }, /não é o original e foi apagado/],
    ['maior que o esperado', { respond: (res, zip) => res.end(Buffer.concat([zip, zip])) }, /maior que o original/],
    ['erro do servidor', { respond: (res) => { res.statusCode = 503; res.end(); } }, /erro 503/],
    ['conexão cai no meio', { respond: (res, zip) => { res.write(zip.subarray(0, 50)); setTimeout(() => res.destroy(), 50); } }, /Confira a internet/],
    ['conexão para no meio', { respond: (res, zip) => { res.write(zip.subarray(0, 50)); } }, /parou no meio/],
    ['zip sem o programa', { files: ['leia.txt', `${VERSION}.manifest`] }, /incompleto/],
    ['zip de outra versão', { files: ['chrome.exe', 'chrome.dll', '150.0.1.1.manifest'] }, /incompleto/],
  ];
  const dir = await tempDir(t);
  for (const [name, options, message] of cases) {
    const { release } = await fakeRelease(t, options);
    const installer = new EngineInstaller({ dir, release, stallMs: 500 });
    await installer.start();
    const status = await finished(() => installer.status());
    assert.match(status.error, message, name);
    assert.equal(status.installed, false, name);
    assert.deepEqual(await fs.readdir(dir), [], name);
  }
  const { release } = await fakeRelease(t);
  const installer = new EngineInstaller({ dir, release });
  await installer.start();
  const status = await finished(() => installer.status());
  assert.deepEqual([status.installed, status.error], [true, null]);
});

test('fechar o programa no meio do download limpa tudo; restos de uma queda somem ao ligar', { skip: windowsOnly }, async (t) => {
  quiet(t);
  const { release } = await fakeRelease(t, { respond: (res, zip) => { res.write(zip.subarray(0, 50)); } });
  const dir = await tempDir(t);
  const installer = new EngineInstaller({ dir, release });
  await installer.start();
  while ((await installer.status()).received_bytes === 0) await sleep(10);
  await installer.stop();
  assert.deepEqual(await fs.readdir(dir), []);

  await fs.mkdir(path.join(dir, 'baixando-abc', 'files'), { recursive: true });
  await fs.mkdir(path.join(dir, 'outra-pasta'));
  await startTestBackend(t, { enginesPath: dir });
  assert.deepEqual(await fs.readdir(dir), ['outra-pasta']);
});

/** Página do programa, com o que as telas abaixo repetem. */
async function openPage(t, url, viewport = { width: 1320, height: 820 }) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  t.after(() => assert.deepEqual(problems, []));
  return {
    page,
    row: (name) => page.locator('#rows tr', { hasText: name }),
    shot: (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }),
    goto: () => page.goto(url),
    edit: async (name) => {
      await page.locator('#rows tr', { hasText: name }).getByRole('button', { name: 'Mais opções' }).click();
      await page.locator('#row-menu').getByRole('button', { name: 'Editar' }).click();
      await page.locator('#editor[open]').waitFor();
    },
  };
}

/** Motor de mentira: anota quem abriu em qual navegador. */
function fakeLaunches(t) {
  const manual = [];
  t.mock.method(ManualEngine.prototype, 'launch', async (profile) => {
    manual.push(profile.name);
    return { context: null, version: VERSION, closed: new Promise(() => {}), close: async () => ({ clean: true }) };
  });
  const standard = t.mock.method(chromium, 'launchPersistentContext', () => assert.fail('abriu no navegador errado'));
  return { manual, standard: () => standard.mock.callCount() };
}

test('tela: abrir sem o navegador baixado oferece baixar ali, e nunca abre no padrão', { skip: windowsOnly }, async (t) => {
  quiet(t);
  let failing = true;
  let finish;
  const { release, requests } = await fakeRelease(t, {
    respond: (res, zip) => {
      if (failing) { res.statusCode = 503; return res.end(); }
      res.write(zip.subarray(0, 100));
      finish = () => res.end(zip.subarray(100));
    },
  });
  const { url, profileManager, browserLauncher } = await startTestBackend(t, { engineRelease: release });
  const launches = fakeLaunches(t);
  const { page, row, shot, goto } = await openPage(t, url);
  const dialog = page.locator('#engine-dialog');
  const download = dialog.getByRole('button', { name: 'Baixar e abrir' });

  await goto();
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Loja');
  assert.equal(await page.getByLabel('Navegador').inputValue(), 'clearcote');
  await page.getByText('Você pode salvar o perfil antes de terminar').waitFor();
  await shot('novo-sem-baixar');
  await page.getByRole('button', { name: 'Salvar' }).click(); // sem baixar nada
  await row('Loja').getByText('Clearcote').waitFor();
  assert.equal(profileManager.getAllProfiles()[0].engine, 'clearcote');

  // Fechar a janela deixa o perfil fechado, sem erro e sem baixar.
  await row('Loja').getByRole('button', { name: 'Abrir' }).click();
  await download.waitFor();
  await shot('abrir-oferece');
  await dialog.getByRole('button', { name: 'Fechar janela' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#message').isVisible(), false);
  assert.deepEqual([requests.length, launches.manual.length, browserLauncher.openCount], [0, 0, 0]);

  await row('Loja').getByRole('button', { name: 'Abrir' }).click();
  await download.click();
  await dialog.getByText('erro 503').waitFor();
  await shot('abrir-falhou');
  await page.setViewportSize({ width: 560, height: 420 });
  for (const label of ['Baixar e abrir', 'Fechar janela']) {
    const box = await dialog.getByRole('button', { name: label }).boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= 420, `${label} fora da tela`);
  }
  await shot('abrir-falhou-560x420');
  await page.setViewportSize({ width: 1320, height: 820 });
  assert.equal(launches.manual.length, 0);
  failing = false;
  await download.click();
  await dialog.getByText(/^Baixando/).waitFor();
  await shot('abrir-baixando');
  finish();
  await dialog.waitFor({ state: 'hidden' });
  await row('Loja').getByText('Aberto', { exact: true }).waitFor();
  assert.deepEqual([launches.manual, launches.standard()], [['Loja'], 0]);
  await shot('lista-navegador');

  // Com o navegador já baixado, o campo não fala mais em baixar.
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.getByText('Os sites não veem que é automatizado, e tela, processador').waitFor();
  assert.equal(await page.locator('#engine-field .download').isVisible(), false);
  await shot('novo-baixado');
});

test('tela: em massa, recusar o download pergunta uma vez só; o padrão abre normalmente', { skip: windowsOnly }, async (t) => {
  quiet(t);
  const { release, requests } = await fakeRelease(t);
  const { url, profileManager, browserLauncher } = await startTestBackend(t, { engineRelease: release });
  await profileManager.createProfile('Comum');
  // Nomes que não cabem no código do perfil (0-9, a-f), que também aparece na linha.
  for (const name of ['Loja1', 'Loja2', 'Loja3']) await profileManager.createProfile(name, null, { engine: 'clearcote' });
  const { page, row, goto } = await openPage(t, url);
  await goto();
  await row('Loja3').waitFor();
  await page.getByLabel('Selecionar todos desta página').check();
  await page.locator('#bulk-open').click();
  await page.locator('#engine-dialog').getByRole('button', { name: 'Fechar janela' }).click();
  await page.getByRole('button', { name: 'Abrir todos mesmo assim' }).click(); // estão todos sem proxy
  await page.getByText(/^Loja2: O navegador deste perfil ainda não foi baixado.*Loja1: /).waitFor();
  assert.equal(await page.locator('#engine-dialog').isVisible(), false);
  await row('Comum').getByText('Aberto', { exact: true }).waitFor();
  assert.deepEqual([requests.length, browserLauncher.openCount], [0, 1]);
});

test('tela: perfil antigo continua no navegador dele, e BROWSER_ENGINE manda no novo', async (t) => {
  const { url, profileManager } = await startTestBackend(t, { browserEngine: { name: 'playwright' } });
  const { id } = await profileManager.createProfile('Velho');
  const before = profileManager.getProfileById(id);
  const { page, row, shot, goto, edit } = await openPage(t, url);
  await goto();
  await row('Velho').getByText('Chromium').waitFor();
  await edit('Velho');
  const field = page.getByLabel('Navegador');
  assert.equal(await field.inputValue(), 'playwright');
  assert.ok(!(await field.textContent()).includes('recomendado'));
  await page.getByText('Os sites conseguem perceber que é automatizado.').waitFor();
  await shot('editar-antigo');
  await page.getByLabel('Tags').fill('x');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await page.locator('#editor').waitFor({ state: 'hidden' });
  const { updated_at: a, tags: b, ...after } = profileManager.getProfileById(id);
  const { updated_at: c, tags: d, ...same } = before;
  assert.deepEqual(after, same);

  await page.getByRole('button', { name: 'Novo perfil' }).click();
  assert.equal(await field.inputValue(), 'playwright');
  assert.ok(!(await field.textContent()).includes('recomendado'));
});

test('tela: fora do Windows só existe o Chromium; motor muito atrasado avisa', async (t) => {
  const { url, profileManager } = await startTestBackend(t);
  const { page, row, shot, goto, edit } = await openPage(t, url);
  let change = { available: false, recommended_engine: null };
  await page.route('**/engine', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), ...change } });
  });
  await goto();
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.locator('#editor[open]').waitFor();
  assert.deepEqual(await page.getByLabel('Navegador').locator('option').allTextContents(), ['Chromium (testes)']);

  await profileManager.createProfile('Importado', null, { engine: 'clearcote' });
  await goto();
  await edit('Importado');
  await page.getByText('Este navegador só funciona no Windows.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Baixar navegador' }).isVisible(), false);
  assert.equal(await page.getByLabel('Navegador').inputValue(), 'clearcote'); // não troca sozinho

  change = { available: true, recommended_engine: 'clearcote', installed: true, outdated: true, program_version: '170.0.1.1' };
  await goto();
  await row('Importado').getByText('Clearcote, muito atrasado').waitFor();
  await edit('Importado');
  await page.getByText(`muito atrasado (${MAJOR}; o Chromium já está no 170)`).waitFor();
  await shot('atrasado');
});

for (const [width, height] of [[1320, 820], [560, 420]]) {
  test(`tela: Cancelar e Salvar sempre visíveis em ${width}x${height}`, async (t) => {
    const { url, profileManager } = await startTestBackend(t);
    const { id } = await profileManager.createProfile('Alto', null, { engine: 'clearcote' });
    profileManager.recordOpened(id, '161.0.8219.4'); // com o aviso, a janela fica no maior tamanho
    const { page, shot, goto, edit } = await openPage(t, url, { width, height });
    await goto();
    await edit('Alto');
    const inView = async (name) => {
      for (const label of ['Cancelar', 'Salvar']) {
        const box = await page.locator('#editor').getByRole('button', { name: label }).boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= height && box.x >= 0 && box.x + box.width <= width, `${name}: ${label} fora da tela`);
      }
    };
    await inView('no começo');
    await shot(`editar-${width}x${height}`);
    await page.getByLabel('Anotações').scrollIntoViewIfNeeded();
    await inView('no fim');
    await page.locator('#form [name="proxy"]').fill('ruim');
    await page.getByRole('button', { name: 'Salvar' }).click();
    const message = page.locator('#form-error');
    await message.waitFor();
    const box = await message.boundingBox();
    assert.ok(box.y >= 0 && box.y + box.height <= height, 'o erro ficou fora da tela');
    await inView('com erro');
    await shot(`editar-erro-${width}x${height}`);
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await page.getByRole('button', { name: 'Novo perfil' }).click();
    await inView('novo');
    await shot(`novo-${width}x${height}`);
  });
}

const headed = process.env.HEADED === '1' && process.env.MOTOR_PATH;
test('tela: perfil novo, sem mexer em nada, abre no motor de verdade', { skip: !headed }, async (t) => {
  const { browserEngine } = loadConfig({ BROWSER_ENGINE_PATH: process.env.MOTOR_PATH });
  const { url, profileManager, browserLauncher } = await startTestBackend(t, { browserEngine });
  const { page, row, goto } = await openPage(t, url);
  await goto();
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Real');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await row('Real').getByRole('button', { name: 'Abrir' }).click();
  await row('Real').getByText('Aberto', { exact: true }).waitFor({ timeout: 60000 });
  const [profile] = profileManager.getAllProfiles();
  assert.deepEqual([profile.engine, profile.engine_version], ['clearcote', VERSION]);
  assert.throws(() => browserLauncher.getContext(profile.id), { code: 'NO_AUTOMATION' });
  await row('Real').getByRole('button', { name: 'Fechar' }).click();
  await row('Real').getByText('Fechado', { exact: true }).waitFor({ timeout: 90000 });
});

test('tela: escolher o navegador, baixar e ver os avisos', { skip: windowsOnly }, async (t) => {
  let failing = true;
  let release_;
  const { release } = await fakeRelease(t, {
    respond: (res, zip) => {
      if (failing) return res.end(Buffer.alloc(zip.length));
      res.write(zip.subarray(0, 100));
      release_ = () => res.end(zip.subarray(100));
    },
  });
  const { url, profileManager } = await startTestBackend(t, { engineRelease: release });
  const used = await profileManager.createProfile('Usado');
  profileManager.recordOpened(used.id, '161.0.8219.4');
  const legacy = await profileManager.createProfile('Antigo');
  profileManager.recordOpened(legacy.id); // aberto antes de a versão ser gravada
  await profileManager.createProfile('Virgem'); // veio da API ou da 1.0.0, e nunca abriu
  const swapped = await profileManager.createProfile('Trocado', null, { engine: 'clearcote' });
  profileManager.recordOpened(swapped.id, '161.0.8219.4');

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  const field = page.getByLabel('Navegador');
  const save = () => page.getByRole('button', { name: 'Salvar' }).click();
  const edit = async (name) => {
    await page.locator('#rows tr', { hasText: name }).getByRole('button', { name: 'Mais opções' }).click();
    await page.locator('#row-menu').getByRole('button', { name: 'Editar' }).click();
    await page.locator('#editor[open]').waitFor();
  };
  const closed = () => page.locator('#editor').waitFor({ state: 'hidden' });
  const options = () => field.locator('option').evaluateAll((all) => all.map((o) => (o.disabled ? `[${o.text}]` : o.text)));
  const engineOf = (name) => profileManager.getAllProfiles().find((p) => p.name === name).engine;

  await page.goto(url);
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Novo');
  assert.equal(await field.inputValue(), 'clearcote');
  const download = page.getByRole('button', { name: 'Baixar navegador' });
  assert.deepEqual(await options(), [`Clearcote ${MAJOR} (recomendado)`]); // o Chromium não é oferecido
  await shot('motor-falta');
  await download.click();
  await page.getByText('não é o original e foi apagado').waitFor();
  await shot('motor-erro');
  failing = false;
  await download.click();
  await page.getByText(/^Baixando/).waitFor();
  await shot('motor-baixando');
  release_();
  await page.locator('#engine-field .download').waitFor({ state: 'hidden' });
  assert.equal(await download.isVisible(), false);
  await save();
  await closed();
  assert.equal(profileManager.getAllProfiles().find((p) => p.name === 'Novo').engine, 'clearcote');

  // Editar outro campo mantém o navegador, e a edição também não oferece o Chromium.
  await edit('Novo');
  assert.deepEqual(await options(), [`Clearcote ${MAJOR}`]);
  await page.getByLabel('Tags').fill('x');
  await save();
  await closed();
  assert.equal(profileManager.getAllProfiles().find((p) => p.name === 'Novo').engine, 'clearcote');

  for (const name of ['Usado', 'Antigo']) {
    await edit(name);
    assert.deepEqual(await options(), ['Chromium (só neste perfil)']);
    await page.getByText('Para usar o Clearcote, crie um perfil novo.').waitFor();
    if (name === 'Usado') await shot('motor-aviso');
    await page.getByLabel('Tags').fill('y');
    await save();
    await closed();
    assert.equal(engineOf(name), 'playwright'); // continua abrindo onde estão os logins
  }

  // Nunca aberto: salvar outro campo não troca, e passar para o Clearcote é possível e não tem volta.
  await edit('Virgem');
  assert.equal(await field.inputValue(), 'playwright');
  assert.deepEqual(await options(), ['[Chromium (só neste perfil)]', `Clearcote ${MAJOR}`]);
  await shot('motor-virgem');
  await page.getByLabel('Tags').fill('y');
  await save();
  await closed();
  assert.equal(engineOf('Virgem'), 'playwright');
  await edit('Virgem');
  await field.selectOption('clearcote');
  await save();
  await closed();
  assert.equal(engineOf('Virgem'), 'clearcote');
  await edit('Virgem');
  assert.deepEqual(await options(), [`Clearcote ${MAJOR}`]);
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await closed();

  // Trocado antes, quando a tela deixava: os logins estão no Chromium, e dá para voltar.
  await edit('Trocado');
  await page.getByText(`Atenção: este perfil já foi usado no Chromium (161) e não abre no ${MAJOR}`).waitFor();
  await field.selectOption({ label: 'Chromium (só neste perfil)' });
  await save();
  await closed();
  assert.equal(engineOf('Trocado'), 'playwright');
  assert.deepEqual(problems, []);
});

/** Um navegador já baixado, como o instalador deixa. */
async function putEngine(dir, version) {
  const folder = path.join(dir, `clearcote-${version}`);
  await fs.mkdir(folder, { recursive: true });
  for (const file of ['chrome.exe', 'chrome.dll', `${version}.manifest`]) await fs.writeFile(path.join(folder, file), 'x');
  return path.join(folder, 'chrome.exe');
}

test('atualização: baixa a nova sozinha, usa a anterior enquanto isso e depois a apaga', { skip: windowsOnly }, async (t) => {
  quiet(t);
  let finish;
  const { release, requests } = await fakeRelease(t, { respond: (res, zip) => { res.write(zip.subarray(0, 50)); finish = () => res.end(zip.subarray(50)); } });
  const dir = await tempDir(t);
  await putEngine(dir, '99.0.1.1');
  const previous = await putEngine(dir, '157.0.1.1'); // mais nova que a 99, apesar da ordem alfabética
  await putEngine(dir, '170.0.1.1'); // de uma versão posterior do programa: não é usada nem apagada
  const { api } = await startTestBackend(t, { enginesPath: dir, engineRelease: release });
  const status = async () => (await api('GET', '/engine')).body;

  while (!finish) await sleep(10);
  const during = await status();
  assert.deepEqual([during.installed, during.version, during.update_version, during.state], [true, '157.0.1.1', VERSION, 'downloading']);
  const installer = new EngineInstaller({ dir, release });
  assert.equal((await installer.installed()).executablePath, previous);

  finish();
  const after = await finished(status);
  assert.deepEqual([after.installed, after.version, after.update_version, after.error], [true, VERSION, null, null]);
  assert.equal(requests.length, 1);

  // Um arquivo em uso, como num navegador aberto, segura a pasta inteira.
  const open = await fs.open(previous);
  await installer.update();
  assert.deepEqual((await fs.readdir(dir)).sort(), ['clearcote-157.0.1.1', `clearcote-${VERSION}`, 'clearcote-170.0.1.1']);
  assert.equal((await fs.readdir(path.dirname(previous))).length, 3);
  await open.close();
  await installer.update();
  assert.deepEqual((await fs.readdir(dir)).sort(), [`clearcote-${VERSION}`, 'clearcote-170.0.1.1']);
  assert.equal(requests.length, 1);
});

test('atualização: falhar mantém a anterior; sem nenhum baixado, nada começa sozinho', { skip: windowsOnly }, async (t) => {
  quiet(t);
  const { release, requests } = await fakeRelease(t, { respond: (res) => { res.statusCode = 503; res.end(); } });
  const dir = await tempDir(t);
  const installer = new EngineInstaller({ dir, release });
  await installer.update();
  assert.equal(requests.length, 0);

  await putEngine(dir, '157.0.1.1');
  await installer.update();
  const status = await finished(() => installer.status());
  assert.match(status.error, /erro 503/);
  assert.deepEqual([status.installed, status.version], [true, '157.0.1.1']);
  assert.deepEqual(await fs.readdir(dir), ['clearcote-157.0.1.1']);

  await installer.stop();
  await installer.update(); // fechando o programa: não recomeça
  assert.equal(requests.length, 1);
});

test('tela: avisa que o navegador novo está vindo, sem pedir nada', { skip: windowsOnly }, async (t) => {
  let finish;
  const { release } = await fakeRelease(t, { respond: (res, zip) => { res.write(zip.subarray(0, 50)); finish = () => res.end(zip.subarray(50)); } });
  const dir = await tempDir(t);
  await putEngine(dir, '157.0.1.1');
  const { url } = await startTestBackend(t, { enginesPath: dir, engineRelease: release });
  const { page, goto, shot } = await openPage(t, url);
  await goto();
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.getByText('Baixando a versão nova deste navegador em segundo plano').waitFor();
  assert.equal(await page.getByLabel('Navegador').locator('option').textContent(), 'Clearcote 157 (recomendado)');
  assert.equal(await page.getByRole('button', { name: 'Baixar navegador' }).isVisible(), false);
  await shot('motor-atualizando');
  finish();
});

test('tela: recomenda um proxy por perfil quando falta ou se repete', async (t) => {
  const { url, profileManager, proxyStore } = await startTestBackend(t);
  const used = proxyStore.create({ proxy: '10.0.0.1:8000', name: 'Usado' });
  const free = proxyStore.create({ proxy: '10.0.0.2:8000', name: 'Livre' });
  await profileManager.createProfile('Loja', null, { proxy_id: used.id });
  const { page, goto, edit, shot } = await openPage(t, url);
  const advice = page.locator('#proxy-advice');
  const list = page.getByLabel('Escolher da lista');
  const typed = page.getByLabel('Proxy', { exact: false }).and(page.locator('[name="proxy"]'));
  await goto();
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.getByText('Recomendamos comprar um proxy para cada perfil.').waitFor();
  assert.doesNotMatch(await advice.textContent(), /IP repetido/);
  await shot('proxy-recomendacao');
  await list.selectOption(free.id);
  assert.equal(await advice.isVisible(), false);
  await list.selectOption(used.id);
  assert.match(await advice.textContent(), /IP repetido: este proxy já está em outro perfil\.[^]*Recomendamos/);
  await shot('proxy-repetido');
  await typed.fill('10.0.0.3:8000');
  assert.equal(await advice.isVisible(), false);
  await typed.fill(' ');
  assert.equal(await advice.isVisible(), true);
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await edit('Loja'); // o proxy é só dele
  assert.equal(await advice.isVisible(), false);
});
