/**
 * Mede se o Fingerprint.com junta perfis deste PC, e se acusa algum de adulterado.
 *
 *   MOTOR_PATH=/caminho/chrome.exe node scripts/medir-separacao.js casos.json
 *
 * Cada caso: { nome, semente, maquina?, perfil?, tirar?, por?, idioma?, fuso?, proxy? }
 *   combinacao  a combinação dos perfis novos (src/engine/slots.js), como o programa usa
 *   maquina   troca campos da identidade (threads, memory, screen, gpu), só nesta medição
 *   perfil    acrescenta campos ao --fingerprint-profile
 *   marca     desenha e se declara como a outra placa que existe neste PC (intel, nvidia ou amd)
 *   escala    abre o navegador inteiro nesta escala (1, 1.25, 1.5), e a tela declarada acompanha
 *   tirar/por opções do motor retiradas (pelo começo do texto) ou acrescentadas
 *   proxy     true = usa a primeira linha do arquivo em PROXY_FILE, que nunca é mostrada
 *   motor     "chrome" = o Chrome instalado, para referência
 *
 * JUNTOS=2 abre dois por vez. Nada é lido dos perfis do programa: cada caso usa uma pasta nova, apagada no fim.
 * Grava em reports/ (fora do Git). O IP aparece só como um código curto.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { identityFor } from '../src/engine/identity.js';
import { findContradictions } from '../src/engine/lab/compare.js';
import { freePort, pickSites, visitNative } from '../src/engine/lab/external.js';
import { startLab } from '../src/engine/lab/server.js';
import { chromiumArgs, clearcoteArgs, ManualEngine } from '../src/engine/ManualEngine.js';
import { readPc } from '../src/engine/pc.js';
import { normalizeConnection, parseProxyLine } from '../src/proxy/proxyInput.js';
import { formatProxy, parseProxy } from '../src/utils/proxy.js';

const SITE = pickSites(['fingerprint']);
const MIN_FREE = 500 * 1024 * 1024;
const PREFIX = '--fingerprint-profile=';
/** O site recusa (erro 429) quem testa depressa demais. Isto é o intervalo mínimo entre duas visitas. */
const GAP_MS = Number(process.env.INTERVALO ?? 30) * 1000;
let nextVisit = 0;
const waitTurn = async () => {
  const wait = nextVisit - Date.now();
  nextVisit = Math.max(Date.now(), nextVisit) + GAP_MS;
  if (wait > 0) await sleep(wait);
};
const code = (text) => (text ? createHash('sha256').update(text).digest('hex').slice(0, 6) : null);

async function readProxy() {
  if (!process.env.PROXY_FILE) throw new Error('Informe PROXY_FILE');
  const [line] = (await fs.readFile(process.env.PROXY_FILE, 'utf8')).split(/\r?\n/).filter((text) => text.trim());
  return parseProxy(formatProxy(normalizeConnection(parseProxyLine(line))));
}

const merge = (base, extra) => {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    out[key] = value && typeof value === 'object' && !Array.isArray(value) ? merge(base?.[key] ?? {}, value) : value;
  }
  return out;
};

const argsFor = (item) => async (profile, options) => {
  if (item.motor === 'chrome') return [...chromiumArgs(profile, options), ...(item.por ?? [])];
  let args = await clearcoteArgs(profile, { ...options, pc: seenAs(await readPc(), item) });
  if (item.perfil) {
    args = args.map((arg) => {
      if (!arg.startsWith(PREFIX)) return arg;
      const json = JSON.parse(gunzipSync(Buffer.from(arg.slice(PREFIX.length), 'base64')));
      return PREFIX + gzipSync(JSON.stringify(merge(json, item.perfil))).toString('base64');
    });
  }
  if (item.escala) args.push(`--force-device-scale-factor=${item.escala}`);
  return [...args.filter((arg) => !(item.tirar ?? []).some((start) => arg.startsWith(start))), ...(item.por ?? [])];
};

/** Os sinais que interessam para comparar perfis, tirados do laboratório local. */
function signals({ page, only }) {
  return {
    canvas: page.canvas, audio: only.audio, fontes: code(only.fonts.join()), webgl: page.webgl?.image,
    placa: page.webgl?.renderer, limitesWebgl: `${page.webgl?.maxTexture}/${page.webgl?.maxVertexUniforms}`, extensoesWebgl: page.webgl?.extensions,
    memoria: page.deviceMemory, nucleos: page.hardwareConcurrency, tela: `${only.screen.width}x${only.screen.height}`,
    texto: only.textWidths.canvas, vozes: code(JSON.stringify(only.voices)), idioma: page.language, fuso: page.timezone,
    versaoWindows: page.uaData?.platformVersion, toque: only.maxTouchPoints, som: only.audioRate, permissao: only.permission,
  };
}

/** Este PC, visto com outra placa dele ou com outra escala. */
function seenAs(pc, { marca: maker = pc.maker, escala: scale = pc.scale }) {
  const side = (value) => Math.round((value * pc.scale) / scale);
  return { ...pc, maker, scale, screen: { width: side(pc.screen.width), height: side(pc.screen.height) } };
}

async function measure(item, realPc) {
  const pc = seenAs(realPc, item);
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'separacao-'));
  const lab = await startLab();
  const port = await freePort();
  let session;
  try {
    while (os.freemem() < MIN_FREE) await sleep(1000);
    const engine = new ManualEngine({
      name: item.motor ?? 'clearcote', language: 'pt-BR', profileArgs: argsFor(item),
      executablePath: item.motor === 'chrome' ? process.env.CHROME_PATH : process.env.MOTOR_PATH,
      extraArgs: [`--remote-debugging-port=${port}`],
    });
    const identity = merge(identityFor(item.semente ?? 1, pc, item.combinacao), item.maquina ?? {});
    const profile = {
      id: item.nome, seed: item.semente ?? 1, userDataDir, identity,
      fingerprint_config: buildFingerprint({ locale: item.idioma ?? 'pt-BR', ...(item.fuso && { timezoneId: item.fuso }) }),
    };
    session = await engine.launch(profile, { proxy: item.proxy ? await readProxy() : null, url: lab.url });
    const report = await lab.result();
    const checks = findContradictions(report, { language: item.idioma ?? 'pt-BR', timezone: item.fuso });
    await waitTurn();
    const [site] = await visitNative({ port, sites: SITE });
    if (/"error": "429/.test(site.text ?? '')) throw new Error('o site recusou por excesso de testes (429)');
    const fact = (label) => site.facts?.find((f) => f.label === label)?.value ?? null;
    const raw = (name) => new RegExp(`^${name}: "?([^"\\n]+)`, 'm').exec(site.text ?? '')?.[1] ?? null;
    const ip = /\bip(?:_address|v4)?:\s*"([^"]+)"/i.exec(site.text ?? '')?.[1];
    return {
      nome: item.nome, motor: session.version, hora: new Date().toISOString(), erro: site.error,
      visitante: fact('Identificador do visitante'), adulterado: fact('Navegador adulterado'), robo: fact('Robô'), vpn: fact('VPN'), vm: fact('Máquina virtual'),
      notaAdulterado: Number(raw('tampering_ml_score')), anomalia: Number(raw('anomaly_score')), suspeita: Number(raw('suspect_score')),
      confianca: Number(raw('score')), conhecido: raw('visitor_found') === 'true',
      ip: code(ip), regras: `${checks.filter((c) => c.ok).length}/${checks.length}`, falhas: checks.filter((c) => !c.ok).map((c) => c.id),
      sinais: signals(report), caso: item, texto: site.text,
    };
  } catch (error) {
    return { nome: item.nome, erro: error.message.split('\n')[0] };
  } finally {
    await session?.close();
    lab.close();
    await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
  }
}

const cases = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
const pc = await readPc();
const queue = [...cases];
const results = [];
await Promise.all(Array.from({ length: Number(process.env.JUNTOS ?? 1) }, async () => {
  while (queue.length) {
    const item = queue.shift();
    const result = await measure(item, pc);
    results.push(result);
    const { nome, erro, visitante, adulterado, notaAdulterado, anomalia, conhecido, ip, regras, motor, sinais: s } = result;
    console.log(erro ? `${nome}: NÃO MEDIU: ${erro}`
      : `${nome} | ${visitante} | ${conhecido ? 'já visto' : 'novo'} | adulterado: ${adulterado} (${notaAdulterado}, ${anomalia}) | ip ${ip} | ${regras} | ${s.nucleos}n ${s.memoria}GB ${s.tela} | ${motor}`);
  }
}));
const dir = path.join(import.meta.dirname, '..', 'reports');
await fs.mkdir(dir, { recursive: true });
await fs.writeFile(path.join(dir, `separacao-${Date.now()}.json`), JSON.stringify(results, null, 2));
