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
import { RELEASE } from '../src/engine/release.js';
import { startTestBackend } from './helpers.js';

const windowsOnly = process.platform !== 'win32';
const VERSION = '158.0.8127.107';

async function tempDir(t, name = 'motor-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), name));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
}

/** Um zip com a forma do verdadeiro, servido por HTTP. `respond` troca a resposta. */
async function fakeRelease(t, { files = ['chrome.exe', 'chrome.dll', `${VERSION}.manifest`], respond } = {}) {
  const dir = await tempDir(t, 'motor-zip-');
  await fs.mkdir(path.join(dir, 'motor_x64'));
  for (const file of files) await fs.writeFile(path.join(dir, 'motor_x64', file), 'x');
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  execFileSync(tar, ['-a', '-cf', 'motor.zip', 'motor_x64'], { cwd: dir });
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
  const { body: created } = await api('POST', '/profiles', { name: 'B', engine: 'fingerprint-chromium' });
  assert.deepEqual([created.engine, created.engine_version], ['fingerprint-chromium', null]);

  // Outro campo não mexe no navegador.
  assert.equal((await api('PUT', `/profiles/${created.id}`, { name: 'B2' })).body.engine, 'fingerprint-chromium');
  assert.equal((await api('PUT', `/profiles/${created.id}`, { engine: 'playwright' })).body.engine, 'playwright');
  await api('PUT', `/profiles/${created.id}`, { engine: 'fingerprint-chromium' });

  for (const engine of ['outro', 'chromium-manual', '', null, 5, ['playwright']]) {
    for (const res of [await api('POST', '/profiles', { name: 'C', engine }), await api('PUT', `/profiles/${created.id}`, { engine })]) {
      assert.equal(res.status, 400);
      assert.match(res.body.error.message, /engine desconhecido: use playwright ou fingerprint-chromium/);
    }
  }
  assert.equal(profileManager.countProfiles(), 2);

  profileManager.recordOpened(created.id, VERSION);
  const exported = profileManager.exportProfile(created.id);
  assert.deepEqual([exported.engine, exported.engine_version], ['fingerprint-chromium', VERSION]);
  const copy = await profileManager.importProfile(exported);
  assert.deepEqual([copy.engine, copy.engine_version], ['fingerprint-chromium', null]); // a pasta é nova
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

  const refused = await api('PUT', `/profiles/${id}`, { engine: 'fingerprint-chromium', name: 'Outro' });
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'PROFILE_OPEN']);
  assert.equal(profileManager.getProfileById(id).name, 'Aberto'); // nada foi salvo pela metade
  assert.equal((await api('PUT', `/profiles/${id}`, { engine: 'playwright', name: 'Mesmo' })).status, 200);
  await api('POST', `/profiles/${id}/close`);
  assert.equal((await api('PUT', `/profiles/${id}`, { engine: 'fingerprint-chromium' })).status, 200);

  const missing = await api('POST', `/profiles/${id}/open`);
  assert.deepEqual([missing.status, missing.body.error.code], [409, 'ENGINE_NOT_INSTALLED']);
  assert.equal(profileManager.getProfileById(id).engine_version, version);
});

test('launcher: pede o motor pelo nome; sem catálogo, não abre no navegador errado', async (t) => {
  quiet(t);
  const asked = [];
  const session = { context: null, version: '1.2.3.4', closed: new Promise(() => {}), close: async () => ({ clean: true }) };
  const launcher = new BrowserLauncher({ getEngine: async (name) => { asked.push(name); return { name, launch: async () => session }; } });
  assert.equal((await launcher.open({ id: 'a', engine: 'fingerprint-chromium' })).engineVersion, '1.2.3.4');
  await launcher.open({ id: 'b', engine: 'playwright' });
  assert.deepEqual(asked, ['fingerprint-chromium', 'playwright']);
  await launcher.closeAll();

  const script = new BrowserLauncher();
  await assert.rejects(script.open({ id: 'a', engine: 'fingerprint-chromium' }), { code: 'ENGINE_UNAVAILABLE' });
  assert.equal(script.isOpen('a'), false);
});

test('BROWSER_ENGINE_PATH dispensa o download, com qualquer BROWSER_ENGINE', async (t) => {
  const installer = new EngineInstaller({ dir: await tempDir(t) });
  const catalog = (env) => createEngineCatalog({ configured: loadConfig(env).browserEngine, installer });
  const plain = catalog({});
  assert.equal((await plain.status()).installed, false);
  await assert.rejects(plain.get('fingerprint-chromium'), { code: 'ENGINE_NOT_INSTALLED' });

  const local = catalog({ BROWSER_ENGINE_PATH: process.execPath });
  assert.equal(local.defaultEngine, 'playwright');
  assert.equal((await local.get('fingerprint-chromium')).name, 'fingerprint-chromium');
  assert.equal((await local.get('playwright')).name, 'playwright');
  const status = await local.download(); // já existe: não baixa nada
  assert.deepEqual([status.installed, status.state], [true, 'idle']);

  assert.equal(catalog({ BROWSER_ENGINE: 'fingerprint-chromium', BROWSER_ENGINE_PATH: process.execPath }).defaultEngine, 'fingerprint-chromium');
  const manual = catalog({ BROWSER_ENGINE: 'chromium-manual', BROWSER_ENGINE_PATH: process.execPath });
  assert.equal((await manual.get('playwright')).name, 'chromium-manual');
  await assert.rejects(manual.get('fingerprint-chromium'), { code: 'ENGINE_NOT_INSTALLED' });
});

test('a versão, o hash e o endereço são os do README', async () => {
  const readme = await fs.readFile(new URL('../src/engine/README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(`\`${RELEASE.sha256}\``));
  assert.ok(readme.includes(path.posix.basename(RELEASE.url)));
  assert.ok(RELEASE.url.startsWith(`https://github.com/adryfish/fingerprint-chromium/releases/download/${RELEASE.version}/`));
});

test('download pela API: uma vez só, conferido, e a pasta aparece pronta', { skip: windowsOnly }, async (t) => {
  const { release, requests } = await fakeRelease(t);
  const { api, dir } = await startTestBackend(t, { engineRelease: release });
  const before = (await api('GET', '/engine')).body;
  assert.deepEqual([before.installed, before.state, before.default_engine], [false, 'idle', 'playwright']);

  const started = await Promise.all([api('POST', '/engine/download'), api('POST', '/engine/download')]);
  assert.deepEqual(started.map((res) => res.status), [202, 202]);
  const done = await finished(async () => (await api('GET', '/engine')).body);
  assert.deepEqual([done.installed, done.error, done.received_bytes], [true, null, release.size]);
  assert.deepEqual(await fs.readdir(path.join(dir, 'engines')), [`fingerprint-chromium-${VERSION}`]); // sem restos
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

  await page.goto(url);
  await page.getByRole('button', { name: 'Novo perfil' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Novo');
  assert.equal(await field.inputValue(), 'playwright');
  const download = page.getByRole('button', { name: 'Baixar navegador' });
  assert.equal(await download.isVisible(), false);
  await field.selectOption({ label: 'Fingerprint Chromium 158' });
  await page.getByText('já usado no navegador padrão não abre neste').waitFor();
  await shot('motor-falta');
  await download.click();
  await page.getByText('não é o original e foi apagado').waitFor();
  await shot('motor-erro');
  failing = false;
  await download.click();
  await page.getByText(/^Baixando/).waitFor();
  await shot('motor-baixando');
  release_();
  await page.locator('#engine-step').waitFor({ state: 'hidden' });
  assert.equal(await download.isVisible(), false);
  await save();
  await closed();
  assert.equal(profileManager.getAllProfiles().find((p) => p.name === 'Novo').engine, 'fingerprint-chromium');

  // Editar outro campo mantém o navegador, e voltar ao padrão avisa que não tem volta.
  await edit('Novo');
  assert.equal(await field.inputValue(), 'fingerprint-chromium');
  await field.selectOption('playwright');
  await page.getByText('não abre mais no 158').waitFor();
  await field.selectOption('fingerprint-chromium');
  await page.getByLabel('Tags').fill('x');
  await save();
  await closed();
  assert.equal(profileManager.getAllProfiles().find((p) => p.name === 'Novo').engine, 'fingerprint-chromium');

  for (const name of ['Usado', 'Antigo']) {
    await edit(name);
    await field.selectOption('fingerprint-chromium');
    await page.getByText('Atenção: este perfil já foi usado no navegador padrão (161) e não abre no 158').waitFor();
    if (name === 'Usado') await shot('motor-aviso');
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await closed();
  }
  assert.deepEqual(problems, []);
});
