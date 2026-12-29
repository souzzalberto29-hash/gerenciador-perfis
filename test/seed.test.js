import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { BrowserLauncher } from '../src/core/BrowserLauncher.js';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { up } from '../src/db/migrations/008-seed.js';
import { createEngine } from '../src/engine/index.js';
import { MAX_SEED, randomSeed, seedFromProfileId } from '../src/engine/seed.js';
import { startTestBackend } from './helpers.js';

/** Contas feitas fora do programa (sha256sum). Não atualize: são as identidades já em uso. */
const KNOWN = {
  'perfil-a': 0x31269146,
  '3f2b8c1e-0000-4000-8000-000000000001': 0xbe60d3c,
};

test('migração 008: perfis existentes e da lixeira mantêm a identidade', (t) => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE profiles (id TEXT PRIMARY KEY, deleted_at TEXT)');
  const [active, trashed] = Object.keys(KNOWN);
  const insert = db.prepare('INSERT INTO profiles VALUES (?, ?)');
  insert.run(active, null);
  insert.run(trashed, '2026-12-01T00:00:00.000Z');
  up(db);
  assert.deepEqual(Object.fromEntries(db.prepare('SELECT id, seed FROM profiles').raw().all()), KNOWN);
  for (const [id, seed] of Object.entries(KNOWN)) assert.equal(seedFromProfileId(id), seed);

  const set = db.prepare('UPDATE profiles SET seed = ? WHERE id = ?');
  for (const bad of [0, -1, MAX_SEED + 1, 1.5, 'x']) assert.throws(() => set.run(bad, active), /CHECK/, String(bad));
  for (const ok of [1, MAX_SEED]) set.run(ok, active);
});

test('semente sorteada: dentro do limite e nunca uma já usada', () => {
  const tried = [];
  const seed = randomSeed((s) => { tried.push(s); return tried.length < 4; });
  assert.equal(tried.length, 4);
  assert.equal(seed, tried[3]);
  assert.ok(tried.every((s) => Number.isInteger(s) && s >= 1 && s <= MAX_SEED));
});

test('perfil novo: semente própria, que não sai do id', async (t) => {
  const { profileManager } = await startTestBackend(t);
  const profiles = [];
  for (let i = 0; i < 20; i += 1) profiles.push(await profileManager.createProfile(`P${i}`));
  assert.equal(new Set(profiles.map((p) => p.seed)).size, 20);
  assert.ok(profiles.every((p) => p.seed >= 1 && p.seed <= MAX_SEED && p.seed !== seedFromProfileId(p.id)));
});

test('exportar, apagar de vez e importar mantém a semente', async (t) => {
  const { profileManager } = await startTestBackend(t);
  const original = await profileManager.createProfile('Loja');
  const json = JSON.stringify(profileManager.exportProfile(original.id));
  profileManager.trashProfile(original.id);

  // Na lixeira a semente ainda tem dono, que pode ser restaurado.
  const copy = await profileManager.importProfile(json);
  assert.notEqual(copy.seed, original.seed);
  assert.match(copy.warnings.join(), /identidade nova/);

  await profileManager.deleteProfile(original.id);
  const back = await profileManager.importProfile(json);
  assert.notEqual(back.id, original.id);
  assert.equal(back.seed, original.seed);
  assert.deepEqual(back.warnings, []);
  assert.equal(profileManager.getProfileById(back.id).seed, original.seed);
});

test('importar o mesmo arquivo várias vezes ao mesmo tempo não repete a semente', async (t) => {
  const { profileManager } = await startTestBackend(t);
  const copies = await Promise.all(Array.from({ length: 5 }, () => profileManager.importProfile({ name: 'X', seed: 77 })));
  assert.equal(new Set(copies.map((c) => c.seed)).size, 5);
  assert.equal(copies.filter((c) => c.seed === 77 && !c.warnings.length).length, 1);
  assert.equal(copies.filter((c) => c.warnings.length === 1).length, 4);
});

test('importar JSON antigo volta com a identidade que o id dava; sem id, avisa', async (t) => {
  const { profileManager } = await startTestBackend(t);
  const old = await profileManager.importProfile({ id: 'perfil-a', name: 'Antigo' });
  assert.equal(old.seed, KNOWN['perfil-a']);
  assert.deepEqual(old.warnings, []);
  assert.match((await profileManager.importProfile({ name: 'Feito à mão' })).warnings.join(), /nem o id/);
});

test('importar semente inválida é recusado e não cria nada', async (t) => {
  const { profileManager } = await startTestBackend(t);
  for (const seed of [0, -5, 1.5, MAX_SEED + 1, '42', null, true, {}]) {
    await assert.rejects(profileManager.importProfile({ id: 'perfil-a', name: 'X', seed }), { code: 'VALIDATION_ERROR', message: /seed/ });
  }
  assert.equal(profileManager.countProfiles(), 0);
});

test('PUT não troca a semente; devolver a mesma junto com outra mudança pode', async (t) => {
  const { api } = await startTestBackend(t);
  const { body: profile } = await api('POST', '/profiles', { name: 'A', seed: 5 });
  assert.notEqual(profile.seed, 5); // a API também não deixa escolher ao criar
  for (const seed of [profile.seed === 9 ? 8 : 9, null, String(profile.seed)]) {
    const { status, body } = await api('PUT', `/profiles/${profile.id}`, { name: 'B', seed });
    assert.equal(status, 400);
    assert.match(JSON.stringify(body), /identidade do perfil/);
  }
  const same = await api('PUT', `/profiles/${profile.id}`, { ...profile, name: 'C' });
  assert.equal(same.status, 200);
  assert.deepEqual([same.body.name, same.body.seed], ['C', profile.seed]);
});

test('motor recusa perfil sem semente, e a explicação chega a quem pediu', { skip: process.platform !== 'win32' }, async () => {
  // Aponta para um executável que não existe: se tentasse abrir, o erro seria outro.
  const engine = createEngine({ name: 'fingerprint-chromium', executablePath: 'C:/nao-existe/chrome.exe', version: '158.0.0.0' });
  const launcher = new BrowserLauncher({ engine });
  for (const seed of [undefined, null, 0, '42']) {
    const profile = { id: 'p', name: 'p', seed, proxy: null, userDataDir: 'C:/nao-existe/perfil', fingerprint_config: buildFingerprint() };
    await assert.rejects(launcher.open(profile), { code: 'PROFILE_WITHOUT_SEED', message: /semente/ });
  }
  assert.equal(launcher.isOpen('p'), false);
});
