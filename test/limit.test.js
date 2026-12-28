import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestBackend } from './helpers.js';

test('10 abertos ao mesmo tempo, o 11º é recusado', async (t) => {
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

// Abre uma janela de verdade na tela: só roda com HEADED=1.
test('janela visível abre e fecha', { skip: process.env.HEADED !== '1' }, async (t) => {
  const { api, profileManager } = await startTestBackend(t, { headless: false });
  const { id } = await profileManager.createProfile('Janela');
  assert.equal((await api('POST', `/profiles/${id}/open`)).body.status, 'open');
  assert.equal((await api('POST', `/profiles/${id}/close`)).status, 200);
});
