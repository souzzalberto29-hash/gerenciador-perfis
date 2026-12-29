import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { put, setup } from './backupHelpers.js';

test('200 perfis: tempo, espaço e o programa respondendo', async (t) => {
  const { service, dir, dest, profileManager, run, api } = await setup(t);
  const created = [];
  for (let i = 0; i < 200; i += 1) created.push(await profileManager.createProfile(`Falso ${i}`));
  const FILES = 30;
  await Promise.all(created.map(async ({ userDataDir }, p) => {
    for (let d = 0; d < 6; d += 1) fsSync.mkdirSync(path.join(userDataDir, `Default/d${d}`), { recursive: true });
    fsSync.mkdirSync(path.join(userDataDir, 'Default/Cache'));
    fsSync.writeFileSync(path.join(userDataDir, 'Default/Cache/lixo'), Buffer.alloc(200000));
    for (let f = 0; f < FILES; f += 1) fsSync.writeFileSync(path.join(userDataDir, `Default/d${f % 6}/f${f}`), Buffer.alloc(f === 0 ? 1000000 : 15000, p * 7 + f));
  }));
  const size = async (root) => {
    const seen = new Set();
    let total = 0;
    for (const e of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const s = await fs.stat(path.join(e.parentPath, e.name), { bigint: true });
      if (!seen.has(s.ino)) total += Number(s.size);
      seen.add(s.ino);
    }
    return Math.round(total / 1048576);
  };
  let slowest = 0;
  const measure = async (label) => {
    let running = true;
    const ping = (async () => {
      while (running) {
        const at = performance.now();
        await api('GET', '/health');
        slowest = Math.max(slowest, performance.now() - at);
        await sleep(50);
      }
    })();
    const at = performance.now();
    await run();
    const ms = Math.round(performance.now() - at);
    running = false;
    await ping;
    t.diagnostic(`${label}: ${ms} ms, destino com ${await size(dest)} MB`);
    return ms;
  };
  t.diagnostic(`dados: ${await size(path.join(dir, 'profiles'))} MB em ${200 * (FILES + 1)} arquivos`);
  await measure('primeiro backup');
  await measure('sem mudança');
  for (const { userDataDir } of created.slice(0, 20)) await put(userDataDir, { 'Default/d1/f1': 'mudou' });
  await measure('20 perfis mudaram');
  t.diagnostic(`resposta mais lenta do programa durante os backups: ${Math.round(slowest)} ms`);
  assert.ok(slowest < 2000);
  assert.equal((await service.list())[0].left_out.length, 0);
});
