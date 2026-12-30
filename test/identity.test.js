import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { identityFor } from '../src/engine/identity.js';
import { clearcoteArgs } from '../src/engine/ManualEngine.js';
import { describePc, readPc } from '../src/engine/pc.js';

const LAPTOP = { maker: 'intel', laptop: true, scale: 1.25, screen: { width: 1536, height: 864 }, taskbar: 48 };
const DESKTOP = { maker: 'nvidia', laptop: false, scale: 1, screen: { width: 1920, height: 1080 }, taskbar: 48 };
const AMD = { ...DESKTOP, maker: 'amd' };
const short = ({ threads, memory, screen, gpu }) => `${threads}/${memory} ${screen.width}x${screen.height} ${/0x0000(\w+)/.exec(gpu?.renderer)?.[1]}`;
const SEEDS = Array.from({ length: 2000 }, (_, i) => i * 7919 + 1);

test('identidade congelada: se este teste falhar, perfis que já existem mudariam de computador', () => {
  const frozen = (pc) => [1, 2, 42, 1001, 0x7fffffff].map((seed) => short(identityFor(seed, pc)));
  assert.deepEqual(frozen(LAPTOP), ['16/16 1536x864 9A60', '12/8 1536x960 A7A1', '12/16 2048x1280 A7A1', '16/16 1536x960 9A60', '16/16 1536x864 9A60']);
  assert.deepEqual(frozen(DESKTOP), ['16/32 1920x1080 2504', '16/16 3840x2160 2489', '16/32 3840x2160 2489', '12/16 3840x2160 2504', '12/16 1920x1080 2507']);
  assert.deepEqual(frozen(AMD), ['12/32 1920x1080 73FF', '12/16 3840x2160 73FF', '16/16 3840x2160 73DF', '12/16 3840x2160 73DF', '16/16 1920x1080 73FF']);
});

test('toda identidade cabe no que este PC deixa ver', () => {
  for (const pc of [LAPTOP, DESKTOP, AMD, { ...DESKTOP, laptop: true }, { ...AMD, laptop: true }, { ...LAPTOP, laptop: false }]) {
    for (const seed of SEEDS) {
      const { threads, memory, screen, gpu } = identityFor(seed, pc);
      assert.ok(screen.width >= pc.screen.width && screen.height >= pc.screen.height);
      assert.deepEqual([screen.availWidth, screen.availHeight, screen.scale], [screen.width, screen.height - 48, pc.scale]);
      assert.ok([8, 16, 32].includes(memory) && threads >= 8 && threads <= 24);
      assert.equal(gpu.maker, pc.maker);
      assert.match(gpu.renderer, /^ANGLE \((Intel|NVIDIA|AMD), .+ \(0x0000[0-9A-F]{4}\) Direct3D11 vs_5_0 ps_5_0, D3D11\)$/);
      assert.equal(/Laptop/.test(gpu.renderer), pc.laptop && pc.maker === 'nvidia');
    }
  }
});

test('perfis variam, e trocar de monitor só muda a tela de quem não cabe mais', () => {
  assert.ok(new Set(SEEDS.map((seed) => short(identityFor(seed, LAPTOP)))).size > 40);
  const bigger = { ...LAPTOP, screen: { width: 1536, height: 960 } };
  for (const seed of SEEDS) {
    const [before, after] = [identityFor(seed, LAPTOP), identityFor(seed, bigger)];
    if (before.screen.height >= 960) assert.deepEqual(after, before);
    else assert.deepEqual([after.threads, after.memory, after.gpu], [before.threads, before.memory, before.gpu]);
  }
  const huge = { ...DESKTOP, screen: { width: 5120, height: 1440 } };
  assert.equal(identityFor(1, huge).screen.width, 5120); // maior que todas da tabela: a real
  assert.equal(identityFor(1, { ...LAPTOP, maker: null }).gpu, null);
});

const raw = (extra) => ({
  screens: [{ primary: true, width: 1536, height: 864, free: 816 }],
  cards: [{ id: 'PCI\\VEN_10DE&DEV_25A2', width: 1920, height: 1080 }, { id: 'PCI\\VEN_8086&DEV_9A60', width: 1920, height: 1080 }],
  dpi: 120, battery: true, ...extra,
});

test('leitura do PC: placa integrada primeiro, escala, monitores e barra de tarefas', () => {
  assert.deepEqual(describePc(raw()), { ...LAPTOP, adapters: {} });
  // Placa sem tela ligada não desenha.
  const cards = [{ id: 'PCI\\VEN_8086&DEV_A780', width: null, height: null }, { id: 'PCI\\VEN_10DE&DEV_2503', width: 1920, height: 1080 }];
  assert.equal(describePc(raw({ cards })).maker, 'nvidia');
  assert.equal(describePc(raw({ cards: [{ id: 'ROOT\\BasicDisplay', width: 1920, height: 1080 }] })).maker, null);
  // A escala mudou sem sair do Windows: vale a que a tela mostra.
  assert.equal(describePc(raw({ dpi: 96 })).scale, 1.25);
  assert.equal(describePc(raw({ cards: [], dpi: null })).scale, 1);
  // 1920 em 175% dá 1097,14: a conta volta para 1,75.
  assert.equal(describePc(raw({ screens: [{ primary: true, width: 1097, height: 617, free: 569 }], dpi: 168 })).scale, 1.75);
  const screens = [{ primary: true, width: 1536, height: 864, free: 864 }, { width: 2560, height: 1440, free: 1392 }, { width: 1080, height: 1920, free: 1872 }];
  assert.deepEqual([describePc(raw({ screens })).screen, describePc(raw({ screens })).taskbar], [{ width: 2560, height: 1440 }, 48]);
  assert.throws(() => describePc(raw({ screens: [] })), /nenhuma tela/);
});

test('placa declarada: com marcas diferentes, o navegador recebe o número da certa', async () => {
  const intel = { vendor: '8086', device: '9A60', luid: '71260' };
  const nvidia = { vendor: '10DE', device: '25A2', luid: String((3n << 32n) + 72365n) };
  const basic = { vendor: '1414', device: '008C', luid: '72219' };
  const { adapters } = describePc(raw({ adapters: [basic, nvidia, intel] }));
  assert.deepEqual(adapters, { intel: '0,71260', nvidia: '3,72365' });
  // Uma marca só: nada muda em relação ao que sempre foi.
  assert.deepEqual(describePc(raw({ adapters: [basic, nvidia, { ...nvidia, luid: '5' }] })).adapters, {});
  // Duas da mesma marca: a que tem tela ligada.
  const second = { ...nvidia, device: '2503', luid: '9' };
  assert.equal(describePc(raw({ adapters: [second, nvidia, intel] })).adapters.nvidia, '3,72365');

  const flag = async (profile, pc) => (await clearcoteArgs(profile, { pc })).filter((arg) => arg.startsWith('--use-adapter-luid'));
  const profile = { id: 'x', seed: 42, fingerprint_config: buildFingerprint() };
  assert.deepEqual(await flag(profile, { ...LAPTOP, adapters }), ['--use-adapter-luid=0,71260']);
  // Vale a marca do perfil, e não a que este PC teria.
  assert.deepEqual(await flag({ ...profile, identity: identityFor(42, DESKTOP) }, { ...LAPTOP, adapters }), ['--use-adapter-luid=3,72365']);
  assert.deepEqual(await flag({ ...profile, identity: identityFor(42, AMD) }, { ...LAPTOP, adapters }), []);
  assert.deepEqual(await flag(profile, { ...LAPTOP, maker: null, adapters }), []);
  assert.deepEqual(await flag(profile, LAPTOP), []);
});

test('leitura do PC de verdade, dividida entre aberturas seguidas', { skip: process.platform !== 'win32' }, async () => {
  const reading = readPc();
  assert.equal(readPc(), reading);
  const pc = await reading;
  assert.ok(pc.screen.width > 0 && pc.scale >= 1);
});

test('opções: identidade inteira num só pacote, sem ruído', async () => {
  const profile = { id: 'x', seed: 42, fingerprint_config: buildFingerprint() };
  const args = await clearcoteArgs(profile, { version: '158.0.1.1', pc: LAPTOP });
  const packed = args.find((arg) => arg.startsWith('--fingerprint-profile=')).slice('--fingerprint-profile='.length);
  const sent = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')));
  const { threads, screen, gpu } = identityFor(42, LAPTOP);
  assert.deepEqual([sent.hardware_concurrency, sent.screen.width, sent.screen.device_pixel_ratio], [threads, screen.width, 1.25]);
  assert.deepEqual([sent.webgl.webgl1.debug.UNMASKED_RENDERER_WEBGL, sent.webgpu], [gpu.renderer, { vendor: 'intel', architecture: 'gen-12lp' }]);
  assert.ok(args.includes('--disable-canvas-noise') && args.includes('--disable-fingerprint-noise'));
  assert.ok(!args.includes('--disable-gpu-string-spoof'));
  assert.ok((await clearcoteArgs(profile, { pc: { ...LAPTOP, maker: null } })).includes('--disable-gpu-string-spoof'));
});
