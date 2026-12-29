/** Backup e senhas criptografadas juntos: a chave vai no backup e volta com ele. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setup } from './backupHelpers.js';
import { startTestBackend } from './helpers.js';

test('instalação nova, já ligada: a senha criptografada do proxy volta com a chave', async (t) => {
  const old = await setup(t);
  const profile = await old.add('Com proxy', {}, '10.0.0.1:8080:maria:segredo123');
  const backup = await old.run();
  const saved = await fs.readFile(path.join(old.dest, 'backups', backup.id, 'profiles.db'), 'latin1');
  assert.doesNotMatch(saved, /segredo123/);

  const fresh = await startTestBackend(t);
  assert.equal((await fresh.api('GET', '/proxies')).body.length, 0); // já olhou os proxies, ainda sem chave
  await fresh.backupService.configure({ destination: old.dest });
  await fresh.backupService.startRestore(backup.id, { overwrite: false });
  await fresh.backupService.idle();
  const { last_restore: result } = await fresh.backupService.status();
  assert.deepEqual([result.restored.length, result.needs_password], [1, []]);
  const { proxy_id: proxyId } = fresh.profileManager.getProfileById(profile.id);
  assert.equal(fresh.proxyStore.getConnection(proxyId).password, 'segredo123');
});

test('instalação que já tem outra chave: a dela fica, e o resultado pede a senha de novo', async (t) => {
  const old = await setup(t);
  const profile = await old.add('Com proxy', {}, '10.0.0.1:8080:maria:segredo123');
  const backup = await old.run();

  const other = await startTestBackend(t);
  const mine = await other.profileManager.createProfile('Daqui', '10.0.0.2:8080:jose:outrasenha');
  await other.backupService.configure({ destination: old.dest });
  await other.backupService.startRestore(backup.id, { overwrite: false });
  await other.backupService.idle();
  const { last_restore: result } = await other.backupService.status();
  assert.deepEqual(result.needs_password, ['Com proxy']);
  const passwordOf = (id) => other.proxyStore.getConnection(other.profileManager.getProfileById(id).proxy_id).password;
  assert.equal(passwordOf(mine.id), 'outrasenha');
  assert.throws(() => passwordOf(profile.id), { code: 'PROXY_SECRET_UNREADABLE' });
  assert.equal((await other.api('POST', `/profiles/${profile.id}/open`)).status, 409); // nunca abre sem o proxy
});
