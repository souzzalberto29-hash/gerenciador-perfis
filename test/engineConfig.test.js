import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { assertNotNewer, readEngineVersion } from '../src/engine/version.js';
import { startTestBackend } from './helpers.js';

test('BROWSER_ENGINE: padrão, motor manual e erros claros', () => {
  assert.deepEqual(loadConfig({}).browserEngine, {}); // ninguém escolheu: a tela pode recomendar
  assert.deepEqual(loadConfig({ BROWSER_ENGINE: 'playwright' }).browserEngine, { name: 'playwright' });
  const env = { BROWSER_ENGINE: 'fingerprint-chromium', BROWSER_ENGINE_PATH: process.execPath, BROWSER_ENGINE_VERSION: '1.2.3.4' };
  assert.deepEqual(loadConfig(env).browserEngine, { name: 'fingerprint-chromium', executablePath: process.execPath, version: '1.2.3.4' });
  assert.throws(() => loadConfig({ BROWSER_ENGINE: 'outro' }), /BROWSER_ENGINE="outro"/);
  assert.throws(() => loadConfig({ BROWSER_ENGINE: 'fingerprint-chromium' }), /BROWSER_ENGINE_PATH/);
  assert.throws(() => loadConfig({ ...env, BROWSER_ENGINE_PATH: 'nao-existe.exe' }), /não é um arquivo/);
});

const skip = process.env.HEADED !== '1' || !process.env.MOTOR_PATH;
test('a API abre e fecha um perfil no motor escolhido', { skip }, async (t) => {
  const { browserEngine } = loadConfig({ BROWSER_ENGINE: 'fingerprint-chromium', BROWSER_ENGINE_PATH: process.env.MOTOR_PATH });
  const { api, profileManager, browserLauncher } = await startTestBackend(t, { browserEngine });
  const { id } = await profileManager.createProfile('Motor');
  assert.equal((await api('POST', `/profiles/${id}/open`)).body.status, 'open');
  assert.throws(() => browserLauncher.getContext(id), { code: 'NO_AUTOMATION' });
  assert.equal((await api('POST', `/profiles/${id}/close`)).status, 200);
  assert.equal(browserLauncher.isOpen(id), false);
});

test('perfil usado num navegador mais novo é recusado com o motivo', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'motor-falso-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const executablePath = path.join(dir, 'chrome.exe');
  await fs.writeFile(path.join(dir, '99.0.1.2.manifest'), '');
  await fs.writeFile(path.join(dir, '158.0.8127.107.manifest'), '');
  assert.equal(await readEngineVersion(executablePath), '158.0.8127.107');

  const { api, profileManager } = await startTestBackend(t, { browserEngine: { name: 'fingerprint-chromium', executablePath } });
  const { id, userDataDir } = await profileManager.createProfile('Antigo');
  await fs.mkdir(userDataDir, { recursive: true });
  await fs.writeFile(path.join(userDataDir, 'Last Version'), '161.0.8219.4');
  const res = await api('POST', `/profiles/${id}/open`);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'PROFILE_FROM_NEWER_BROWSER');
  await assertNotNewer(userDataDir, '161.0.1.1'); // mesma versão principal: pode
});
