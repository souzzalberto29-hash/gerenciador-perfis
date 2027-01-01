import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { parseSnapshot, resolveIdentity } from '../src/engine/hardwareIdentity.js';
import { identityFor } from '../src/engine/identity.js';
import { clearcoteArgs } from '../src/engine/ManualEngine.js';
import { leastUsedSlot, SLOTS } from '../src/engine/slots.js';
import { startTestBackend } from './helpers.js';

const LAPTOP = { maker: 'intel', laptop: true, scale: 1.25, screen: { width: 1536, height: 864 }, taskbar: 48 };
const DESKTOP = { ...LAPTOP, laptop: false };
const SEEDS = Array.from({ length: 500 }, (_, i) => i * 7919 + 1);
const short = ({ threads, memory, touch }) => `${threads}/${memory}${touch ? ' toque' : ''}`;

test('combinações congeladas: se este teste falhar, perfis que já existem mudariam de computador', () => {
  assert.deepEqual(SLOTS.map((_, slot) => short(identityFor(42, LAPTOP, slot))),
    ['12/16', '8/16 toque', '12/8 toque', '20/16 toque', '16/16', '24/16', '12/32', '16/32']);
  assert.deepEqual(SLOTS.map(({ gpus }) => gpus.map(({ id }) => id).join()),
    ['9A60,46A8,A7A1', '9A49', '46A8,A7A1', 'A7A0,46A6', '9A60,46A6,A7A0', 'A788', '9A60,A7A1', '9A60']);
});

test('fora de notebook Intel, ou sem combinação, vale a identidade de sempre', () => {
  for (const seed of SEEDS) {
    for (const pc of [DESKTOP, { ...LAPTOP, maker: 'nvidia' }, { ...LAPTOP, maker: 'amd' }, { ...LAPTOP, maker: null }]) {
      assert.deepEqual(identityFor(seed, pc, 1), identityFor(seed, pc));
    }
    assert.deepEqual(identityFor(seed, LAPTOP, null), identityFor(seed, LAPTOP));
    assert.ok(!('touch' in identityFor(seed, LAPTOP)));
    assert.equal(identityFor(seed, LAPTOP, 3).screen.width, 1536); // 20 núcleos com toque: só a tela comum
  }
});

test('escolhe a menos usada, e conta o grupo em que os perfis antigos caem', () => {
  const old = (threads, memory, pc = LAPTOP) => ({ identity_slot: null, hardware_identity: { identity: { threads, memory }, pc } });
  const used = (...slots) => slots.map((identity_slot) => ({ identity_slot, hardware_identity: null }));
  assert.equal(leastUsedSlot([]), 0);
  assert.equal(leastUsedSlot([old(20, 16)]), 1);
  assert.equal(leastUsedSlot([...used(0, 1, 2, 3), old(16, 16)]), 5);
  assert.equal(leastUsedSlot([...used(0, 1, 2, 3, 4, 5, 6, 7), old(12, 8)]), 1);
  assert.equal(leastUsedSlot([old(12, 16, DESKTOP), { identity_slot: null, hardware_identity: null }]), 0);
});

test('toque: vai para o navegador com os eventos, e é guardado e conferido', async () => {
  const flags = async (slot) => (await clearcoteArgs({ id: 'x', seed: 42, identity_slot: slot, fingerprint_config: buildFingerprint() }, { pc: LAPTOP }))
    .filter((arg) => /touch/.test(arg));
  assert.deepEqual(await flags(1), ['--fingerprint-max-touch-points=10', '--touch-events=enabled']);
  assert.deepEqual([await flags(0), await flags(null)], [[], []]);
  const { save } = resolveIdentity({ id: 'x', seed: 42, identity_slot: 1 }, LAPTOP);
  assert.equal(save.identity.touch, true);
  assert.deepEqual(parseSnapshot(save), save);
  assert.throws(() => parseSnapshot({ ...save, identity: { ...save.identity, touch: 'sim' } }), /hardware_identity inválida/);
});

test('perfis novos recebem uma combinação cada; exportar e importar mantém a do perfil', async (t) => {
  const { api, profileManager } = await startTestBackend(t);
  const created = [];
  for (let i = 0; i < 9; i += 1) created.push(await profileManager.createProfile(`P${i}`));
  assert.deepEqual(created.map((p) => p.identity_slot), [0, 1, 2, 3, 4, 5, 6, 7, 0]);

  const third = JSON.parse(JSON.stringify(profileManager.exportProfile(created[2].id)));
  assert.equal((await profileManager.importProfile(third)).identity_slot, 1); // a semente já está em uso: é outro perfil
  const { body } = await api('PUT', `/profiles/${created[2].id}`, { identity_slot: 7, name: 'B' });
  assert.equal(body.identity_slot, 2);

  profileManager.trashProfile(created[2].id);
  await profileManager.deleteProfile(created[2].id);
  await assert.rejects(profileManager.importProfile({ ...third, identity_slot: 99 }), /identity_slot inválida/);
  assert.equal((await profileManager.importProfile(third)).identity_slot, 2);
  const { identity_slot: _, ...old } = { ...third, seed: third.seed === 5 ? 6 : 5 };
  assert.equal((await profileManager.importProfile(old)).identity_slot, null); // arquivo de antes das combinações
});
