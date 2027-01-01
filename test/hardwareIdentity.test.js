import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { findConflicts, parseSnapshot, resolveIdentity } from '../src/engine/hardwareIdentity.js';
import { identityFor } from '../src/engine/identity.js';
import { clearcoteArgs } from '../src/engine/ManualEngine.js';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { startTestBackend } from './helpers.js';

const LAPTOP = { maker: 'intel', laptop: true, scale: 1.25, screen: { width: 1536, height: 864 }, taskbar: 48 };
const DESKTOP = { maker: 'nvidia', laptop: false, scale: 1, screen: { width: 1920, height: 1080 }, taskbar: 48 };
const HUGE = { ...LAPTOP, screen: { width: 5120, height: 1440 } };
const VERSION = '158.0.8127.107';

/** Backend com o PC à escolha e um navegador que só anota com que identidade abriria. */
async function start(t, pc = LAPTOP) {
  const state = { pc, opened: [], fail: false };
  const backend = await startTestBackend(t, {
    browserEngine: { name: 'clearcote', executablePath: 'C:\\nao-existe\\chrome.exe', version: VERSION }, readPc: async () => state.pc,
  });
  t.mock.method(backend.browserLauncher, 'open', async (profile) => {
    if (state.fail) throw new Error('não abriu');
    state.opened.push(profile.identity);
    return { profileId: profile.id, status: 'open', engineVersion: VERSION };
  });
  const open = async (id, body) => {
    const res = await backend.api('POST', `/profiles/${id}/open`, body);
    return res.body.error?.code ?? res.body.status;
  };
  const saved = (id) => backend.profileManager.getProfileById(id).hardware_identity;
  return { ...backend, state, open, saved, last: () => state.opened.at(-1) };
}

test('a primeira abertura guarda a identidade, e ela só é guardada se o navegador abrir', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { profileManager, state, open, saved, last } = await start(t);
  const { id, seed, identity_slot: slot } = await profileManager.createProfile('A');
  assert.equal(saved(id), null);
  state.fail = true;
  await open(id);
  assert.equal(saved(id), null);
  state.fail = false;
  assert.equal(await open(id, { identity: 'ask' }), 'open');
  assert.deepEqual(last(), identityFor(seed, LAPTOP, slot));
  assert.deepEqual(saved(id), { identity: last(), pc: { maker: 'intel', laptop: true }, kept_on: null });
});

test('monitor maior desligado, ou barra de tarefas mudada: continua a mesma, sem perguntar', async (t) => {
  const { profileManager, state, open, last } = await start(t, { ...LAPTOP, screen: { width: 2048, height: 1152 } });
  const { id } = await profileManager.createProfile('A');
  await open(id, { identity: 'ask' });
  const first = last();
  state.pc = { ...LAPTOP, taskbar: 60 };
  assert.equal(await open(id, { identity: 'ask' }), 'open');
  assert.deepEqual(last(), first);
});

test('outro PC: pergunta; manter vale para as próximas neste PC; adaptar troca a guardada', async (t) => {
  const { api, profileManager, state, open, saved, last } = await start(t);
  const { id, seed, identity_slot: slot } = await profileManager.createProfile('A');
  await open(id);
  const original = saved(id);

  state.pc = DESKTOP;
  const refused = await api('POST', `/profiles/${id}/open`, { identity: 'ask' });
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'IDENTITY_CHANGED']);
  assert.match(refused.body.error.message, /era Intel e aqui é NVIDIA; a escala da tela era 125% e aqui é 100%.*era um notebook/);
  assert.deepEqual([state.opened.length, saved(id)], [1, original]);

  assert.equal(await open(id, { identity: 'keep' }), 'open');
  assert.deepEqual([last(), saved(id).identity], [original.identity, original.identity]);
  assert.equal(await open(id, { identity: 'ask' }), 'open'); // já respondeu neste PC
  assert.deepEqual(last(), original.identity);
  state.pc = HUGE; // um terceiro: pergunta de novo
  assert.equal(await open(id, { identity: 'ask' }), 'IDENTITY_CHANGED');

  state.pc = DESKTOP;
  assert.equal(await open(id, { identity: 'adapt' }), 'open');
  assert.deepEqual([last(), saved(id).pc.maker, saved(id).kept_on], [identityFor(seed, DESKTOP, slot), 'nvidia', null]);
});

test('API sem "identity": abre como sempre, adaptada, e não perde a original', async (t) => {
  const { api, profileManager, state, open, saved, last } = await start(t);
  const { id, seed, identity_slot: slot } = await profileManager.createProfile('A');
  await open(id);
  const original = saved(id);
  state.pc = DESKTOP;
  assert.equal(await open(id), 'open');
  assert.deepEqual([last(), saved(id)], [identityFor(seed, DESKTOP, slot), original]);
  assert.equal((await api('POST', `/profiles/${id}/open`, { identity: 'outra' })).status, 400);

  // Devolver o perfil inteiro num PUT não muda a identidade.
  const { body } = await api('GET', `/profiles/${id}`);
  assert.equal((await api('PUT', `/profiles/${id}`, { ...body, name: 'B', hardware_identity: null })).status, 200);
  assert.deepEqual(saved(id), original);
});

test('exportar leva a identidade; a cópia com semente nova não a recebe; dado estranho é recusado', async (t) => {
  const { profileManager, open, saved } = await start(t);
  const { id } = await profileManager.createProfile('A');
  await open(id);
  const exported = JSON.parse(JSON.stringify(profileManager.exportProfile(id)));
  assert.equal(saved((await profileManager.importProfile(exported)).id), null);

  const original = saved(id);
  profileManager.trashProfile(id);
  await profileManager.deleteProfile(id);
  const bad = [
    'texto', {}, { ...original, pc: { maker: 'outra', laptop: true } }, { ...original, pc: { maker: 'amd', laptop: true } },
    { ...original, identity: { ...original.identity, threads: '8' } },
    { ...original, identity: { ...original.identity, screen: { ...original.identity.screen, width: 1e9 } } },
    { ...original, identity: { ...original.identity, gpu: { ...original.identity.gpu, renderer: 'x\n--proxy-server=' } } },
  ];
  for (const hardware_identity of bad) await assert.rejects(profileManager.importProfile({ ...exported, hardware_identity }), /hardware_identity inválida/);
  const back = await profileManager.importProfile({ ...exported, hardware_identity: { ...original, extra: 1 } });
  assert.deepEqual(saved(back.id), original);
});

test('regras: folga de 1 pixel, placa desconhecida e perfil sem semente', () => {
  const snapshot = (pc) => resolveIdentity({ id: 'x', seed: 42 }, pc).save;
  const { screen } = snapshot(LAPTOP).identity;
  assert.deepEqual(findConflicts(snapshot(LAPTOP), { ...LAPTOP, screen: { width: screen.width + 1, height: screen.height } }), []);
  assert.equal(findConflicts(snapshot(LAPTOP), { ...LAPTOP, screen: { width: screen.width + 2, height: screen.height } }).length, 1);
  const unknown = snapshot({ ...LAPTOP, maker: null });
  assert.deepEqual(parseSnapshot(unknown), unknown);
  assert.match(findConflicts(unknown, LAPTOP)[0], /era desconhecida e aqui é Intel/);
  assert.throws(() => resolveIdentity({ id: 'x', seed: null }, LAPTOP), { code: 'PROFILE_WITHOUT_SEED' });
});

test('o navegador recebe a identidade guardada, e não a da semente', async () => {
  const identity = identityFor(7, DESKTOP);
  const profile = { id: 'x', seed: 42, fingerprint_config: buildFingerprint() };
  const packed = (args) => args.find((arg) => arg.startsWith('--fingerprint-profile='));
  assert.equal(packed(await clearcoteArgs({ ...profile, identity }, { pc: LAPTOP })), packed(await clearcoteArgs({ ...profile, seed: 7 }, { pc: DESKTOP })));
});

test('tela: pergunta, cancelar deixa fechado, manter e adaptar abrem', async (t) => {
  const { url, profileManager, state, saved } = await start(t);
  const { id } = await profileManager.createProfile('Loja 1');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(url);
  const openButton = page.locator('#rows tr').getByRole('button', { name: 'Abrir' });
  const dialog = page.locator('#identity-dialog');
  const opens = async (count) => { while (state.opened.length < count) await new Promise((resolve) => { setTimeout(resolve, 20); }); };
  await openButton.click();
  await opens(1);

  state.pc = DESKTOP;
  await openButton.click();
  await dialog.getByText('era Intel e aqui é NVIDIA').waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/identidade.png` });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await openButton.click();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  assert.equal(state.opened.length, 1);

  await openButton.click();
  await dialog.getByRole('button', { name: 'Manter a original' }).click();
  await opens(2);
  assert.equal(saved(id).pc.maker, 'intel');
  state.pc = HUGE;
  await openButton.click();
  await dialog.getByRole('button', { name: 'Adaptar a este' }).click();
  await opens(3);
  assert.equal(saved(id).identity.screen.width, 5120);
  assert.deepEqual(problems, []);
});
