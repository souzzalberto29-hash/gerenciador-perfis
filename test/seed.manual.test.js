/**
 * A identidade segue a semente, provado no navegador de verdade, e um laboratório inteiro
 * passa nela. Três regras falham: duas dependem de peças que só o Google distribui, e a do WebGPU é do motor.
 * Abre janelas, uma por vez:
 *   HEADED=1 MOTOR_PATH=.../chrome.exe node --test test/seed.manual.test.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { identityFor } from '../src/engine/identity.js';
import { createEngine } from '../src/engine/index.js';
import { findContradictions } from '../src/engine/lab/compare.js';
import { startLab } from '../src/engine/lab/server.js';
import { readPc } from '../src/engine/pc.js';
import { startTestBackend } from './helpers.js';

const executablePath = process.env.MOTOR_PATH;
const skip = process.env.HEADED !== '1' || process.platform !== 'win32' || !executablePath;

test('identidade: a da tabela, igual ao reabrir e ao importar, diferente na cópia', { skip }, async (t) => {
  const { profileManager } = await startTestBackend(t);
  const engine = createEngine({ name: 'clearcote', executablePath, language: 'pt-BR' });
  const pc = await readPc();
  const seen = async (profile) => {
    const lab = await startLab();
    let session;
    try {
      session = await engine.launch(profile, { url: lab.url });
      const report = await lab.result();
      const failed = findContradictions(report, { language: 'pt-BR' }).filter((rule) => !rule.ok).map((rule) => rule.id);
      assert.deepEqual(failed, ['recursos do WebGPU como no Chrome', 'DRM Widevine', 'vozes do Google']);
      const { page, only } = report;
      const { availWidth, availHeight, width, height } = only.screen;
      const identity = {
        threads: page.hardwareConcurrency, memory: page.deviceMemory, touch: only.maxTouchPoints, renderer: page.webgl.renderer, architecture: page.webgpu?.architecture,
        screen: { width, height, availWidth, availHeight, scale: only.window.dpr },
      };
      const { threads, memory, touch, gpu, screen } = identityFor(profile.seed, pc, profile.identity_slot);
      assert.deepEqual(identity, { threads, memory, touch: touch ? 10 : 0, renderer: gpu.renderer, architecture: gpu.architecture, screen });
      return JSON.stringify(identity);
    } finally {
      await session?.close();
      lab.close();
    }
  };

  const original = await profileManager.createProfile('A');
  const first = await seen(original);
  assert.equal(await seen(original), first, 'reabrir mudou a identidade');

  const second = await profileManager.createProfile('B'); // em notebook Intel, a combinação com toque
  assert.notEqual(await seen(second), first);

  const json = JSON.stringify(profileManager.exportProfile(original.id));
  assert.notEqual((await profileManager.importProfile(json)).seed, original.seed, 'a cópia ficou com a semente do original');

  profileManager.trashProfile(original.id);
  assert.equal((await profileManager.deleteProfile(original.id)).folderRemoved, true);
  const back = await profileManager.importProfile(json);
  assert.notEqual(back.id, original.id);
  assert.equal(await seen(back), first, 'importar mudou a identidade');
});
