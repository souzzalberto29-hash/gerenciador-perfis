/**
 * Abre um perfil em sites de fingerprint e grava um relatório em reports/.
 *
 *   npm run check:external                      identidade de teste, no Clearcote
 *   npm run check:external -- <id>              com a identidade, o fuso e o proxy de um perfil seu
 *   npm run check:external -- --chrome          no Chrome instalado, para servir de referência
 *   npm run check:external -- --playwright      no Chromium do programa
 *   npm run check:external -- --sites creepjs,browserleaks-webgl
 *
 * Usa sempre uma pasta temporária: os cookies e logins do perfil não vão para esses sites, e ele pode
 * estar aberto. O banco é só lido. Para os perfis do programa instalado, aponte DATA_DIR para a pasta de
 * dados dele. Os sites veem o IP do proxy do perfil ou, sem proxy, o seu.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { loadConfig, loadEnvFile } from '../src/config.js';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { ProfileManager } from '../src/core/ProfileManager.js';
import { resolveRegion } from '../src/core/region.js';
import { MIGRATIONS } from '../src/db/migrations/index.js';
import { EngineInstaller } from '../src/engine/EngineInstaller.js';
import { resolveIdentity } from '../src/engine/hardwareIdentity.js';
import { findContradictions } from '../src/engine/lab/compare.js';
import { freePort, pickSites, renderReport, visitAutomated, visitNative } from '../src/engine/lab/external.js';
import { startLab } from '../src/engine/lab/server.js';
import { chromiumArgs, clearcoteArgs, ManualEngine } from '../src/engine/ManualEngine.js';
import { PlaywrightEngine } from '../src/engine/PlaywrightEngine.js';
import { readPc } from '../src/engine/pc.js';
import { ProxyStore } from '../src/proxy/ProxyStore.js';
import { parseProxy } from '../src/utils/proxy.js';

const TEST_SEED = 42;
const removeDir = (dir) => fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

/** Lê o perfil sem alterar o banco: abrir do jeito normal faria as migrações. */
function readProfile(config, id) {
  const db = new Database(config.dbPath, { readonly: true, fileMustExist: true });
  try {
    if (db.pragma('user_version', { simple: true }) !== MIGRATIONS.length) {
      throw new Error('O banco é de outra versão do programa. Abra o programa uma vez nesta versão e tente de novo.');
    }
    const proxyStore = new ProxyStore(db);
    const profile = new ProfileManager({ db, profilesDir: config.profilesPath, proxyStore }).getProfileById(id);
    // Nunca sair pelo IP real no lugar do proxy.
    if (profile.proxy_unreadable) throw new Error('A senha do proxy deste perfil não pode ser lida aqui.');
    const proxy = profile.proxy_id ? proxyStore.get(profile.proxy_id) : null;
    if (proxy && !proxy.last_success_at) throw new Error('O proxy deste perfil nunca foi testado. Teste em Proxies e tente de novo.');
    return resolveRegion(profile, { proxy, language: config.defaultLanguage });
  } finally {
    db.close();
  }
}

async function chromePath() {
  const places = [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter(Boolean)
    .map((dir) => path.join(dir, 'Google/Chrome/Application/chrome.exe'));
  for (const file of [process.env.CHROME_PATH, ...places].filter(Boolean)) {
    if (await fs.stat(file).then(() => true, () => false)) return file;
  }
  throw new Error('Não achei o Google Chrome. Informe o caminho em CHROME_PATH.');
}

async function clearcotePath(config) {
  const file = config.browserEngine.executablePath ?? (await new EngineInstaller({ dir: config.enginesPath }).installed())?.executablePath;
  if (!file) throw new Error('O Clearcote não está baixado. Baixe pelo programa ou informe BROWSER_ENGINE_PATH.');
  return file;
}

async function measureLab(lab, options) {
  try {
    const checks = findContradictions(await lab.result(), options);
    const failed = checks.filter((check) => !check.ok);
    return { total: checks.length, passed: checks.length - failed.length, failed };
  } catch (error) {
    return { error: error.message };
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { chrome: { type: 'boolean' }, playwright: { type: 'boolean' }, sites: { type: 'string' }, 'no-open': { type: 'boolean' } },
    allowPositionals: true,
  });
  if (values.chrome && values.playwright) throw new Error('Escolha --chrome ou --playwright, não os dois');
  if (values.chrome && positionals[0]) throw new Error('--chrome é a referência do PC: use sem o id do perfil');
  const sites = pickSites(values.sites?.split(',').map((id) => id.trim()).filter(Boolean));
  loadEnvFile();
  const config = loadConfig();
  const name = values.chrome ? 'chrome' : values.playwright ? 'playwright' : 'clearcote';

  const found = positionals[0] ? readProfile(config, positionals[0]) : null;
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'perfil-externo-'));
  const profile = { ...(found ?? { id: 'teste', name: 'Teste', seed: TEST_SEED, proxy: null, fingerprint_config: buildFingerprint() }), userDataDir };
  const proxy = parseProxy(profile.proxy);
  let session;
  let lab;
  try {
    lab = await startLab({ id: name });
    const progress = (site) => console.log(`Abrindo ${site.name}...`);
    const details = [['Perfil', profile.name], ['Navegador', name], ['Data', new Date().toLocaleString('pt-BR')], ['Proxy', proxy ? 'sim' : 'não: os sites viram o IP desta internet']];
    let engine;
    let port;
    if (name === 'playwright') engine = new PlaywrightEngine({ language: config.defaultLanguage });
    else {
      port = await freePort();
      if (name === 'clearcote') {
        // Só para medir: nada é gravado no perfil.
        profile.identity = resolveIdentity(profile, await readPc()).identity;
        details.push(['Placa declarada', profile.identity.gpu?.renderer ?? 'a verdadeira']);
      }
      engine = new ManualEngine({
        name, language: config.defaultLanguage,
        executablePath: name === 'chrome' ? await chromePath() : await clearcotePath(config),
        profileArgs: name === 'chrome' ? chromiumArgs : clearcoteArgs,
        extraArgs: [`--remote-debugging-port=${port}`],
      });
    }
    session = await engine.launch(profile, { proxy, url: lab.url });
    details.push(['Versão', session.version]);
    if (session.context) await session.context.pages()[0].goto(lab.url);
    const local = await measureLab(lab, { language: profile.fingerprint_config.locale ?? config.defaultLanguage, timezone: profile.fingerprint_config.timezoneId });
    const results = session.context
      ? await visitAutomated({ context: session.context, sites, progress })
      : await visitNative({ port, sites, progress });

    const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
    const dir = path.join(import.meta.dirname, '..', 'reports', `${stamp}-${name}`);
    await fs.mkdir(dir, { recursive: true });
    for (const result of results) {
      if (!result.image) continue;
      result.imageFile = `${result.site.id}.jpg`;
      await fs.writeFile(path.join(dir, result.imageFile), result.image);
    }
    const file = path.join(dir, 'relatorio.html');
    await fs.writeFile(file, renderReport({ title: `Sites de fingerprint: ${profile.name} (${name})`, details, lab: local, results }));

    console.log(`\nLaboratório local: ${local.error ?? `${local.passed} de ${local.total} regras`}`);
    for (const { site, error, facts } of results) {
      console.log(`\n${site.name}${error ? `: NÃO MEDIU: ${error}` : ''}`);
      for (const { label, value } of facts ?? []) console.log(`  ${label}: ${value ?? 'veja a foto'}`);
    }
    console.log(`\nRelatório: ${file}`);
    if (results.every((result) => result.error)) process.exitCode = 1;
    if (!values['no-open'] && process.platform === 'win32') execFile('explorer.exe', [file], () => {}); // o explorer sempre devolve erro
  } finally {
    await session?.close();
    lab?.close();
    await removeDir(userDataDir);
  }
}

main().catch((error) => {
  console.error(`Não deu para testar: ${error.message}`);
  process.exitCode = 1;
});
