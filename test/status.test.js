import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { loadConfig } from '../src/config.js';
import { startTestBackend } from './helpers.js';

test('/health e /status', async (t) => {
  const { api, profileManager } = await startTestBackend(t, { maxConcurrentBrowsers: 3 });
  assert.deepEqual(await api('GET', '/health'), { status: 200, body: { status: 'ok' } });

  const { id } = await profileManager.createProfile('A');
  await profileManager.createProfile('B');
  await api('POST', `/profiles/${id}/open`);
  const { status, body } = await api('GET', '/status');
  assert.equal(status, 200);
  assert.deepEqual(body.profiles, { total: 2, open: 1 });
  assert.equal(body.maxConcurrentBrowsers, 3);
  assert.ok(body.memory.apiMb > 0 && body.memory.systemUsedMb <= body.memory.systemTotalMb);

  await api('POST', `/profiles/${id}/close`);
  assert.equal((await api('GET', '/status')).body.profiles.open, 0);
});

test('defaultLanguage chega ao navegador', async (t) => {
  let context;
  const original = chromium.launchPersistentContext;
  t.mock.method(chromium, 'launchPersistentContext', async function capture(...args) {
    context = await original.apply(this, args);
    return context;
  });
  const { profileManager, browserLauncher } = await startTestBackend(t, { defaultLanguage: 'fr-FR' });
  await browserLauncher.open(await profileManager.createProfile('A'));
  assert.equal(await context.pages()[0].evaluate('navigator.language'), 'fr-FR');
});

test('configuração: padrões, ambiente e valores inválidos', () => {
  const config = loadConfig({});
  assert.equal(config.maxConcurrentBrowsers, 10);
  assert.equal(config.defaultLanguage, 'pt-BR');
  assert.match(config.profilesPath, /profiles$/);
  assert.match(config.dbPath, /profiles\.db$/);
  assert.match(config.logPath, /logs.app\.log$/);
  assert.equal(loadConfig({ DEFAULT_LANGUAGE: 'en-US' }).defaultLanguage, 'en-US');
  assert.throws(() => loadConfig({ DEFAULT_LANGUAGE: 'português!' }), /DEFAULT_LANGUAGE/);
  assert.throws(() => loadConfig({ MAX_OPEN_BROWSERS: '0' }), /MAX_OPEN_BROWSERS/);
});
