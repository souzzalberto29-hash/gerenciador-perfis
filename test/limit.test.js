import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { BrowserLauncher } from '../src/core/BrowserLauncher.js';
import { startTestBackend } from './helpers.js';

test('com limite de 10, o 11º é recusado', async (t) => {
  const { api, profileManager } = await startTestBackend(t);
  const ids = [];
  for (let i = 0; i < 11; i += 1) ids.push((await profileManager.createProfile(`P${i}`)).id);

  const results = await Promise.all(ids.map((id) => api('POST', `/profiles/${id}/open`)));
  assert.equal(results.filter((r) => r.status === 200).length, 10);
  assert.equal(results.at(-1).body.error.code, 'BROWSER_LIMIT_REACHED');

  const all = await api('POST', '/browsers/close-all');
  assert.equal(all.body.closed.length, 10);
  assert.deepEqual(all.body.failed, []);
});

// Motor de mentira: 50 navegadores de verdade não cabem na memória de qualquer PC.
test('no padrão do programa, abre 50 e recusa o 51º', async () => {
  const engine = {
    name: 'falso',
    async launch() {
      const { promise, resolve } = Promise.withResolvers();
      return { context: null, closed: promise, async close() { resolve(); return { clean: true }; } };
    },
  };
  const launcher = new BrowserLauncher({ maxOpen: loadConfig({}).maxConcurrentBrowsers, engine });
  const profile = (i) => ({ id: `p${i}`, name: `P${i}` });
  await Promise.all(Array.from({ length: 50 }, (_, i) => launcher.open(profile(i))));
  assert.equal(launcher.openCount, 50);
  await assert.rejects(launcher.open(profile(50)), { code: 'BROWSER_LIMIT_REACHED', message: /Limite de 50/ });

  await launcher.close('p0');
  await launcher.open(profile(50));
  assert.equal((await launcher.closeAll()).closed.length, 50);
  assert.equal(launcher.openCount, 0);
});

// Abre uma janela de verdade na tela: só roda com HEADED=1.
test('janela visível abre e fecha', { skip: process.env.HEADED !== '1' }, async (t) => {
  const { api, profileManager } = await startTestBackend(t, { headless: false });
  const { id } = await profileManager.createProfile('Janela');
  assert.equal((await api('POST', `/profiles/${id}/open`)).body.status, 'open');
  assert.equal((await api('POST', `/profiles/${id}/close`)).status, 200);
});
