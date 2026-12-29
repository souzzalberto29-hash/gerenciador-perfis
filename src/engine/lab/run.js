/**
 * Laboratório de fingerprint.
 *
 *   node src/engine/lab/run.js atual chrome motor
 *
 * Alvos: atual, atual-ua, chromium, chrome, motor, motor-auto, produto
 * CHROMIUM_PATH = Chromium comum, fora da pasta do Playwright (lá a sandbox não funciona).
 * MOTOR_PATH = chrome.exe do fingerprint-chromium; CHROME_PATH = Chrome instalado.
 * MOTOR_EXTRA = opções a mais para o motor, separadas por espaço.
 * "produto:perfil-a:canvas" desliga também o disfarce do canvas; aceita vários, com vírgula: canvas,clientrects.
 * LAB_OUT = pasta para salvar os relatórios em JSON.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { BrowserLauncher } from '../../core/BrowserLauncher.js';
import { buildFingerprint } from '../../core/fingerprint.js';
import { ManualEngine, fingerprintChromiumArgs } from '../ManualEngine.js';
import { openNative } from '../nativeProcess.js';
import { seedFromProfileId } from '../seed.js';
import { findContradictions, traits } from './compare.js';
import { startLab } from './server.js';

const LANGUAGE = 'pt-BR';
const TIMEZONE = 'America/New_York'; // diferente do fuso desta máquina, para provar que foi aplicado
const OLD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const motorArgs = (seed) => [
  `--fingerprint=${seed}`, '--fingerprint-platform=windows', '--fingerprint-brand=Chrome',
  `--lang=${LANGUAGE}`, `--accept-lang=${LANGUAGE},pt,en-US,en`, `--timezone=${TIMEZONE}`,
  ...(process.env.MOTOR_EXTRA?.split(' ') ?? []),
];

async function openCurrent(dir, url, changes = {}) {
  const launcher = new BrowserLauncher({ language: LANGUAGE });
  const profile = {
    id: 'lab', name: 'lab', proxy: null, userDataDir: dir, fingerprint_config: buildFingerprint({ timezoneId: TIMEZONE, ...changes }),
  };
  await launcher.open(profile);
  await launcher.getContext('lab').pages()[0].goto(url);
  return () => launcher.close('lab');
}

async function openProcess(executablePath, dir, url, args) {
  const browser = await openNative({ executablePath, userDataDir: dir, args, url });
  return () => browser.close();
}

const need = (name) => process.env[name] || (() => { throw new Error(`Defina ${name}`); })();
const chromePath = () => process.env.CHROME_PATH
  || path.join(os.homedir(), 'AppData/Local/Google/Chrome/Application/chrome.exe');

const TARGETS = {
  atual: { open: (dir, url) => openCurrent(dir, url), timezone: TIMEZONE },
  'atual-ua': { open: (dir, url) => openCurrent(dir, url, { userAgent: OLD_UA }), timezone: TIMEZONE },
  chromium: { open: (dir, url) => openProcess(process.env.CHROMIUM_PATH || chromium.executablePath(), dir, url, [`--lang=${LANGUAGE}`]) },
  chrome: { open: (dir, url) => openProcess(chromePath(), dir, url, [`--lang=${LANGUAGE}`]) },
  motor: { open: (dir, url, seed) => openProcess(need('MOTOR_PATH'), dir, url, motorArgs(seed)), timezone: TIMEZONE },
  // O motor como o aplicativo o abriria; aqui se informa o id de um perfil, e a semente sai dele.
  produto: {
    open: async (dir, url, id, disabled) => {
      const profileArgs = disabled
        ? (profile, options) => fingerprintChromiumArgs(profile, { ...options, disableSpoofing: ['gpu', 'audio', 'font', ...disabled.split(',')] })
        : fingerprintChromiumArgs;
      const engine = new ManualEngine({
        name: 'fingerprint-chromium', executablePath: need('MOTOR_PATH'), version: process.env.MOTOR_VERSION, language: LANGUAGE, profileArgs,
      });
      const session = await engine.launch({ id, seed: seedFromProfileId(id), userDataDir: dir, fingerprint_config: buildFingerprint({ timezoneId: TIMEZONE }) }, { url });
      return () => session.close();
    },
    timezone: TIMEZONE,
  },
  'motor-auto': {
    open: async (dir, url, seed) => {
      const context = await chromium.launchPersistentContext(dir, {
        headless: false, executablePath: need('MOTOR_PATH'), viewport: null, args: motorArgs(seed), ignoreDefaultArgs: ['--enable-automation'],
      });
      await context.pages()[0].goto(url);
      return () => context.close();
    },
    timezone: TIMEZONE,
  },
};

/** Mede um alvo. "motor:42" escolhe a semente. */
export async function measure(target, { dir } = {}) {
  const [name, seed = '1001', disabled] = target.split(':');
  const definition = TARGETS[name];
  if (!definition) throw new Error(`Alvo desconhecido: ${name}. Use: ${Object.keys(TARGETS).join(', ')}`);
  const userDataDir = dir ?? await fs.mkdtemp(path.join(os.tmpdir(), 'lab-'));
  const lab = await startLab({ id: target.replaceAll(':', '-') });
  let close;
  try {
    close = await definition.open(userDataDir, lab.url, seed, disabled);
    const opened = Date.now();
    const report = await lab.result();
    const seconds = (ms) => Math.round(ms / 100) / 10;
    if (report.page.error) throw new Error(`A página principal não terminou: ${report.page.error}`);
    const measured = Date.now();
    const closing = close;
    close = null;
    const closed = await closing();
    const times = { medir: seconds(measured - opened), fechar: seconds(Date.now() - measured), limpo: closed?.clean };
    return { target, times, report, checks: findContradictions(report, { timezone: definition.timezone, language: LANGUAGE }), traits: traits(report) };
  } finally {
    await close?.();
    lab.close();
    if (!dir) await fs.rm(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

async function main() {
  const targets = process.argv.slice(2);
  if (!targets.length) throw new Error(`Informe ao menos um alvo: ${Object.keys(TARGETS).join(', ')}`);
  const settled = [];
  // Dois por vez: com a máquina sobrecarregada, as medições estouram o tempo.
  for (let i = 0; i < targets.length; i += 2) {
    settled.push(...await Promise.allSettled(targets.slice(i, i + 2).map((t) => measure(t))));
  }
  for (const [i, { value, reason }] of settled.entries()) {
    if (reason) {
      console.log(`\n== ${targets[i]}: NÃO MEDIU: ${reason.message}`);
      process.exitCode = 1;
      continue;
    }
    const failed = value.checks.filter((c) => !c.ok);
    console.log(`\n== ${value.target}: ${value.checks.length - failed.length} de ${value.checks.length} regras`);
    for (const { id, detail } of failed) console.log(`   FALHA ${id}: ${detail}`);
    console.log(`   tempos: ${JSON.stringify(value.times)}`);
    console.log(`   traços: ${JSON.stringify(value.traits)}`);
    if (process.env.LAB_OUT) {
      await fs.mkdir(process.env.LAB_OUT, { recursive: true });
      await fs.writeFile(path.join(process.env.LAB_OUT, `${targets[i].replaceAll(':', '-')}.json`), JSON.stringify(value, null, 2));
    }
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
