import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startTestBackend } from './helpers.js';

/** Programa de verdade com uma pasta de backup temporária e atalhos para copiar e restaurar. */
export async function setup(t, overrides = {}) {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'backup-test-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const dest = path.join(outside, 'destino');
  const backend = await startTestBackend(t, overrides);
  const { backupService: service, profileManager } = backend;
  await service.configure({ destination: dest });
  const add = async (name, files = {}, proxy = null) => {
    const profile = await profileManager.createProfile(name, proxy);
    await put(profile.userDataDir, { 'Local State': '{"os_crypt":{}}', 'Default/Network/Cookies': `login de ${name}`, ...files });
    return profile;
  };
  const run = async () => {
    await service.start();
    await service.idle();
    const status = await service.status();
    assert.equal(status.last_error, null);
    return (await service.list())[0];
  };
  const restore = async (id, options) => {
    await service.startRestore(id, options);
    await service.idle();
    return (await service.status()).last_restore;
  };
  return { ...backend, service, dest, outside, add, run, restore };
}

export async function put(root, files) {
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  }
}
