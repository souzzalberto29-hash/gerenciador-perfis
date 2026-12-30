import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GpuCheck, measureGpu } from '../src/engine/gpuCheck.js';
import { findContradictions } from '../src/engine/lab/compare.js';
import { readPc } from '../src/engine/pc.js';

const ADAPTERS = { intel: '0,1', nvidia: '0,2' };
const OPTIONS = { executablePath: 'x.exe', version: '1.2.3.4', maker: 'intel', adapters: ADAPTERS };

async function start(t, measure) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'placas-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const lines = [];
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, (line) => lines.push(line));
  const file = path.join(dir, 'engines', 'placas.json');
  return { lines, file, check: new GpuCheck({ file, measure }) };
}

test('mede uma vez por versão e marca, mesmo depois de religar o Windows', async (t) => {
  const asked = [];
  const { check, file, lines } = await start(t, async ({ adapter }) => {
    asked.push(adapter);
    return { maker: adapter === '0,1' ? 'intel' : 'nvidia', renderer: 'ANGLE' };
  });
  await Promise.all([check.request(OPTIONS), check.request(OPTIONS)]);
  await check.request({ ...OPTIONS, adapters: { intel: '0,8', nvidia: '0,9' } });
  assert.deepEqual(asked, ['0,1']);
  await check.request({ ...OPTIONS, maker: 'nvidia' });
  assert.deepEqual(asked, ['0,1', '0,2']);
  assert.equal(Object.keys(JSON.parse(await fs.readFile(file, 'utf8'))).length, 2);
  assert.ok(!lines.some((line) => line.includes('[WARN]')));
});

test('placa diferente vai para o registro; falha não é guardada e pode repetir', async (t) => {
  let fail = true;
  const { check, lines } = await start(t, async () => {
    if (fail) throw new Error('travou');
    return { maker: 'nvidia', renderer: 'ANGLE (NVIDIA)' };
  });
  await check.request(OPTIONS);
  assert.match(lines.at(-1), /\[WARN\] Não foi possível medir.*travou/);
  fail = false;
  await check.request(OPTIONS);
  assert.match(lines.at(-1), /\[WARN\] O navegador desenha por uma placa diferente.*"declared":"intel"/);
});

test('fechar o programa interrompe a medida', { skip: process.platform !== 'win32' }, async (t) => {
  // Um programa que nunca mede: sem a interrupção, o teste levaria 45 s.
  const { check, lines } = await start(t, (options) => measureGpu({ ...options, executablePath: path.join(process.env.SystemRoot, 'System32', 'charmap.exe') }));
  check.request(OPTIONS);
  await new Promise((resolve) => { setTimeout(resolve, 500); });
  await check.stop();
  await check.request(OPTIONS);
  assert.deepEqual(lines, []);
});

const skip = process.platform !== 'win32' || !process.env.MOTOR_PATH;
test('no motor de verdade, cada número leva à placa da marca', { skip }, async () => {
  const { adapters } = await readPc();
  assert.ok(Object.keys(adapters).length > 1, 'este PC só tem uma marca de placa');
  const results = await Promise.all(Object.entries(adapters)
    .map(async ([maker, adapter]) => [maker, (await measureGpu({ executablePath: process.env.MOTOR_PATH, adapter })).maker]));
  for (const [maker, measured] of results) assert.equal(measured, maker);
});

test('laboratório: limites de outra marca reprovam', () => {
  const context = (webgl, webgpu) => ({
    userAgent: '', platform: 'Win32', languages: ['pt-BR'], language: 'pt-BR', intlLocale: 'pt-BR', headers: {}, webgl, webgpu,
  });
  const failed = (renderer, vendor, uniforms, subgroups, features = ['shader-f16', 'subgroups']) => {
    const page = context({ renderer, maxVertexUniforms: uniforms }, { vendor, subgroupMinSize: subgroups[0], subgroupMaxSize: subgroups[1], features });
    const report = {
      page, sameFrame: page, crossFrame: page, worker: page, navigation: {},
      only: {
        patched: [], screen: {}, window: {}, screenElsewhere: {}, fonts: [], rect: [], rects: {}, textWidths: {}, voices: [], chromeObject: [],
      },
    };
    return findContradictions(report).filter((rule) => !rule.ok && /marca declarada|recursos do WebGPU/.test(rule.id)).map((rule) => rule.id);
  };
  assert.deepEqual(failed('ANGLE (Intel)', 'intel', 4096, [8, 16]), []);
  assert.deepEqual(failed('ANGLE (NVIDIA)', 'nvidia', 4095, [32, 32]), []);
  assert.deepEqual(failed('ANGLE (AMD)', 'amd', 4096, [32, 64]), []);
  assert.deepEqual(failed('ANGLE (Intel)', 'intel', 4095, [32, 32]), ['limites do WebGL são os da marca declarada', 'subgrupos do WebGPU são os da marca declarada']);
  assert.deepEqual(failed('ANGLE (AMD)', 'amd', 4096, [64, 64]), ['subgrupos do WebGPU são os da marca declarada']);
  assert.deepEqual(failed('ANGLE (Intel)', 'intel', 4096, [8, 16], []), ['recursos do WebGPU como no Chrome']);
});
