import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startupTabsArgs } from '../src/engine/startupTabs.js';

async function profileWith(t, files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'abas-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'Default'));
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(dir, 'Default', name), text);
  return dir;
}

test('as abas voltam por padrão: perfil nunca aberto, sem escolha ou com arquivo estragado', async (t) => {
  const on = ['--restore-last-session'];
  assert.deepEqual(await startupTabsArgs(path.join(os.tmpdir(), 'perfil-que-nao-existe')), on);
  assert.deepEqual(await startupTabsArgs(await profileWith(t, { Preferences: '{"session":{}}', 'Secure Preferences': '{}' })), on);
  assert.deepEqual(await startupTabsArgs(await profileWith(t, { Preferences: '{"sess' })), on);
});

test('a escolha do usuário em "Ao iniciar" vale mais que o padrão', async (t) => {
  for (const value of [1, 4, 5]) {
    const choice = JSON.stringify({ session: { restore_on_startup: value } });
    assert.deepEqual(await startupTabsArgs(await profileWith(t, { Preferences: '{}', 'Secure Preferences': choice })), []);
    assert.deepEqual(await startupTabsArgs(await profileWith(t, { Preferences: choice })), []);
  }
});
