/**
 * A identidade segue a semente, provado no navegador de verdade. O programa desliga o
 * disfarce do canvas; aqui ele fica ligado, porque é o que mostra a semente em uso.
 * Abre janelas, uma por vez:
 *   HEADED=1 MOTOR_PATH=.../chrome.exe node --test test/seed.manual.test.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fingerprintChromiumArgs, ManualEngine } from '../src/engine/ManualEngine.js';
import { startLab } from '../src/engine/lab/server.js';
import { startTestBackend } from './helpers.js';

const executablePath = process.env.MOTOR_PATH;
const skip = process.env.HEADED !== '1' || process.platform !== 'win32' || !executablePath;

test('canvas: igual ao reabrir e ao importar, diferente entre perfis e na cópia', { skip }, async (t) => {
  const { profileManager } = await startTestBackend(t);
  const engine = new ManualEngine({
    name: 'fingerprint-chromium', executablePath, language: 'pt-BR',
    profileArgs: (profile, options) => fingerprintChromiumArgs(profile, { ...options, disableSpoofing: ['gpu', 'audio', 'font'] }),
  });
  const canvasOf = async (profile) => {
    const lab = await startLab();
    let session;
    try {
      session = await engine.launch(profile, { url: lab.url });
      const { page } = await lab.result();
      assert.match(page.canvas ?? '', /^[0-9a-f]{16}$/);
      return page.canvas;
    } finally {
      await session?.close();
      lab.close();
    }
  };

  const original = await profileManager.createProfile('A');
  const first = await canvasOf(original);
  assert.equal(await canvasOf(original), first, 'reabrir mudou o canvas');
  assert.notEqual(await canvasOf(await profileManager.createProfile('B')), first, 'dois perfis com o mesmo canvas');

  const json = JSON.stringify(profileManager.exportProfile(original.id));
  assert.notEqual(await canvasOf(await profileManager.importProfile(json)), first, 'a cópia ficou com a identidade do original');

  profileManager.trashProfile(original.id);
  assert.equal((await profileManager.deleteProfile(original.id)).folderRemoved, true);
  const back = await profileManager.importProfile(json);
  assert.notEqual(back.id, original.id);
  assert.equal(await canvasOf(back), first, 'importar mudou o canvas');
});
