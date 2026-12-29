import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { isValidProxy } from '../src/utils/proxyValidator.js';
import { startTestBackend } from './helpers.js';

test('exportar e importar mantém os dados e cria um perfil novo', async (t) => {
  const { profileManager } = await startTestBackend(t);
  const original = await profileManager.createProfile('Loja', '1.2.3.4:80:u:p', {
    fingerprint_config: { locale: 'en-US', viewport: { width: 800, height: 600 } }, tags: ['a'], notes: 'oi',
  });
  const exported = profileManager.exportProfile(original.id);
  const { warnings, ...data } = exported;
  assert.deepEqual(data, original);
  assert.match(warnings.join(), /senha do proxy em texto puro/);
  const open = await profileManager.createProfile('Sem senha', '1.2.3.4:81');
  assert.deepEqual(profileManager.exportProfile(open.id).warnings, []);
  await profileManager.deleteProfile(profileManager.trashProfile(open.id).id);

  for (const data of [exported, JSON.stringify(exported)]) {
    const copy = await profileManager.importProfile(data);
    for (const key of ['name', 'proxy', 'fingerprint_config', 'tags', 'notes']) {
      assert.deepEqual(copy[key], original[key], key);
    }
    assert.notEqual(copy.id, original.id);
    assert.notEqual(copy.userDataDir, original.userDataDir);
    assert.ok(fs.existsSync(copy.userDataDir));
  }
  assert.equal(profileManager.exportAllProfiles().length, 3);

  for (const bad of ['{', 'null', undefined, [], 5, {}, { name: 'x', proxy: 'ruim' }]) {
    await assert.rejects(profileManager.importProfile(bad), { code: 'VALIDATION_ERROR' });
  }
  assert.throws(() => profileManager.exportProfile('nada'), { code: 'NOT_FOUND' });
  assert.equal(profileManager.countProfiles(), 3);
});

test('isValidProxy', () => {
  for (const ok of ['1.2.3.4:8080', '1.2.3.4:8080:user:pass', '1.2.3.4:80:u:pa:ss', 'gate.site.com:80']) {
    assert.equal(isValidProxy(ok), true, ok);
  }
  for (const bad of ['', null, 5, '1.2.3.4', '999.1.1.1:80', '1.2.3:80', '1.2.3.4:0', '1.2.3.4:70000', '1.2.3.4:80:user', '1.2.3.4:80::p']) {
    assert.equal(isValidProxy(bad), false, String(bad));
  }
});
