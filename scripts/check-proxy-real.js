/**
 * Confere, com proxies de verdade, se o programa esconde o IP desta máquina e se fuso e idioma
 * saem certos. Abre janelas e usa a internet. Só Windows.
 *
 *   MOTOR_PATH=.../chrome.exe node scripts/check-proxy-real.js <arquivo> [opções]
 *
 * <arquivo>: um proxy por linha, nos formatos do README. Nada dele aparece na tela.
 *   --engine=playwright | fingerprint-chromium   só um navegador
 *   --type=http | socks5                         só um tipo de proxy
 *   --control   abre também sem proxy, para provar que as medições enxergam um vazamento
 *   --site      abre também a página do ipleak.net, que tenta o WebRTC por fora (só no navegador padrão)
 *
 * Banco, perfis e log ficam numa pasta temporária (DATA_DIR, se informado), apagada no fim.
 * Serviços externos: o de consulta de IP do programa, ipleak.net (IP e IPv6) e bash.ws (DNS).
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../src/config.js';
import { BrowserLauncher } from '../src/core/BrowserLauncher.js';
import { ProfileManager } from '../src/core/ProfileManager.js';
import { localeForCountry, normalizeTimezone } from '../src/core/region.js';
import { openDatabase } from '../src/db/database.js';
import { createEngineCatalog } from '../src/engine/catalog.js';
import { EngineInstaller } from '../src/engine/EngineInstaller.js';
import { browserProcesses, watchConnections } from '../src/engine/lab/connections.js';
import { startRelay } from '../src/engine/lab/relay.js';
import { startRemoteLab } from '../src/engine/lab/remote.js';
import { DEFAULT_ENGINE, FINGERPRINT_ENGINE } from '../src/engine/names.js';
import { DEFAULT_LOOKUP_URL, parseLookup } from '../src/proxy/ipLookup.js';
import { ProxyService } from '../src/proxy/ProxyService.js';
import { ProxyStore } from '../src/proxy/ProxyStore.js';
import { parseProxyLine } from '../src/proxy/proxyInput.js';
import { logger } from '../src/utils/logger.js';
import { formatProxy } from '../src/utils/proxy.js';

const LABEL = { [DEFAULT_ENGINE]: 'Padrão', [FINGERPRINT_ENGINE]: 'Fingerprint' };
/** Dizem o IP de quem pergunta e deixam a página ler. O segundo só existe em IPv6. */
const SITE = 'https://ipleak.net/json/';
const SITE_V6 = 'https://ipv6.ipleak.net/json/';
/** Endereço reservado para documentação: não existe, então só a tentativa importa. */
const NOWHERE_V6 = '2001:db8::1';
/** Memória livre para abrir dois navegadores ao mesmo tempo sem travar o PC. */
const ROOM_FOR_TWO = 1.5 * 1024 ** 3;

const { values: options, positionals: [file] } = parseArgs({
  allowPositionals: true,
  options: { engine: { type: 'string' }, type: { type: 'string' }, control: { type: 'boolean' }, site: { type: 'boolean' } },
});

const secrets = new Set();
const redact = (value) => {
  let text = String(value);
  for (const secret of secrets) text = text.replaceAll(secret, '***');
  return text;
};

function getJson(url, requestOptions = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 20000, ...requestOptions }, async (response) => {
      try {
        let text = '';
        for await (const chunk of response) text += chunk;
        resolve(text);
      } catch (error) { reject(error); }
    }).on('error', reject).on('timeout', function expired() { this.destroy(new Error('tempo esgotado')); });
  });
}

/** Tudo que identifica esta máquina: IPv4 público, IPv6 públicos e endereços da rede local. */
async function myAddresses(lookupUrl) {
  const own = Object.values(os.networkInterfaces()).flat().filter((a) => !a.internal).map((a) => a.address);
  const { ip } = parseLookup(await getJson(lookupUrl, { family: 4 }));
  return [ip, ...own.map((a) => a.toLowerCase())];
}

const mentions = (text, addresses) => addresses.filter((a) => (
  a.includes(':') ? text.toLowerCase().includes(a) : new RegExp(`(?<![\\d.])${a.replaceAll('.', '\\.')}(?![\\d.])`).test(text)
));

/** Quem resolveu os nomes deste teste do bash.ws, segundo o próprio bash.ws. */
async function dnsResolvers(id) {
  const list = JSON.parse(await getJson(`https://bash.ws/dnsleak/test/${id}?json`));
  if (!Array.isArray(list)) return []; // ninguém consultou os nomes
  return list.filter((x) => x.type === 'dns').map(({ ip, country, asn }) => ({ ip, country: country?.toUpperCase(), asn }));
}
const dnsNames = (id, count = 3) => Array.from({ length: count }, (_, i) => `${i + 1}.${id}.bash.ws`);

async function main() {
  // O Playwright manda até 127.0.0.1 pelo proxy, e a página do laboratório não abriria. Só isso muda.
  process.env.PLAYWRIGHT_DISABLE_FORCED_CHROMIUM_PROXIED_LOOPBACK = '1';
  if (!file) throw new Error('Informe o arquivo com os proxies, um por linha');
  // Antes de qualquer outra coisa: daqui em diante nada disto pode aparecer.
  const connections = (await fs.readFile(file, 'utf8')).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line, i) => {
    try { return parseProxyLine(line); } catch { throw new Error(`A linha ${i + 1} do arquivo não é um proxy válido`); }
  });
  for (const c of connections) for (const secret of [c.password, c.username, c.host]) if (secret) secrets.add(secret);

  for (const level of ['debug', 'info', 'warn']) console[level] = () => {};
  const showError = console.error;
  console.error = (...args) => showError(...args.map(redact));

  const base = await fs.mkdtemp(path.join(process.env.DATA_DIR || os.tmpdir(), 'proxy-real-'));
  const config = loadConfig({ DATA_DIR: base, IP_LOOKUP_URL: process.env.IP_LOOKUP_URL });
  logger.setFile(path.join(base, 'app.log'));
  const lookupUrl = config.ipLookupUrl ?? DEFAULT_LOOKUP_URL;
  const mine = await myAddresses(lookupUrl);
  mine.forEach((address) => secrets.add(address));
  const myResolvers = new Set();

  const db = openDatabase(config.dbPath);
  const proxyStore = new ProxyStore(db);
  const profileManager = new ProfileManager({ db, profilesDir: config.profilesPath, proxyStore });
  const catalog = createEngineCatalog({
    configured: { name: DEFAULT_ENGINE, executablePath: process.env.MOTOR_PATH }, language: config.defaultLanguage,
    installer: new EngineInstaller({ dir: config.enginesPath }),
  });
  const startUrl = new Map(); // id do perfil -> página inicial
  // O mesmo motor do programa. Só acrescenta a página inicial, que o modo manual recebe ao abrir.
  const getEngine = async (name) => {
    const engine = await catalog.get(name);
    return { name: engine.name, launch: (profile, launch) => engine.launch(profile, { ...launch, url: startUrl.get(profile.id) }) };
  };
  const browserLauncher = new BrowserLauncher({ maxOpen: 2, getEngine });
  const proxyService = new ProxyService({ store: proxyStore, browserLauncher, lookupUrl, language: config.defaultLanguage });

  const results = [];
  const watcher = watchConnections();

  /** Abre como a rota POST /profiles/:id/open e devolve a página do laboratório já respondendo. */
  async function open(id) {
    const lab = await startRemoteLab();
    try {
      startUrl.set(id, lab.url);
      const profile = await proxyService.prepareOpen(() => profileManager.getProfileById(id));
      const { engineVersion } = await browserLauncher.open(profile);
      profileManager.recordOpened(id, engineVersion);
      if (profile.engine === DEFAULT_ENGINE) await browserLauncher.getContext(id).pages()[0].goto(lab.url);
      const seen = await lab.ask('look', [], 20000);
      return { lab, seen, profile, close: async () => { await browserLauncher.close(id); lab.close(); } };
    } catch (error) {
      if (browserLauncher.isOpen(id)) await browserLauncher.close(id);
      lab.close();
      throw error;
    }
  }

  const newDnsId = async () => (await getJson('https://bash.ws/id')).trim();

  /** As tentativas de vazamento, iguais com e sem proxy. */
  async function provoke(lab) {
    const ids = { página: await newDnsId(), 'dns-prefetch': await newDnsId(), WebRTC: await newDnsId() };
    const lookup = await lab.ask('get', [SITE]);
    const v6 = await lab.ask('get', [SITE_V6, 8000]);
    await lab.ask('touch', [dnsNames(ids.página).map((name) => `https://${name}/`)]);
    await lab.ask('hint', ['dns-prefetch', dnsNames(ids['dns-prefetch']).map((name) => `https://${name}/`)]);
    const rtc = await lab.ask('webrtc', [[lab.stunUrl, ...dnsNames(ids.WebRTC).map((name) => `stun:${name}:3478`)]]);
    await lab.ask('touch', [[`http://[${NOWHERE_V6}]/`], 3000]);
    const dns = {};
    for (const [name, id] of Object.entries(ids)) dns[name] = await dnsResolvers(id);
    return { lookup, v6, rtc, dns };
  }

  async function checkProxy(connection, engine) {
    const add = (check, ok, detail = '') => results.push({ engine, type: connection.type, check, ok, detail });
    const { id } = await profileManager.createProfile('Teste', formatProxy(connection), { engine });
    const { userDataDir } = profileManager.getProfileById(id);
    const pids = new Set();
    const commandLines = [];
    const scan = async (dir) => {
      const processes = await browserProcesses(dir);
      if (!processes.length) throw new Error('Não achei os processos do navegador para vigiar');
      for (const p of processes) { pids.add(p.ProcessId); commandLines.push(p.CommandLine ?? ''); }
    };

    const login = randomBytes(6).toString('hex');
    let session = await open(id);
    const proxy = proxyStore.get(profileManager.getProfileById(id).proxy_id);
    const expected = { timezone: normalizeTimezone(proxy.last_timezone), language: localeForCountry(proxy.last_country) };
    try {
      await scan(userDataDir);
      const { lab, seen } = session;
      const { lookup, v6, rtc, dns } = await provoke(lab);
      const site = lookup.text ? parseLookup(lookup.text) : null;
      add('HTTPS abre', lookup.status === 200, lookup.error);
      add('IP do site = saída do proxy', site?.ip === proxy.last_ip);
      add('IP do site diferente do meu', Boolean(site) && !mine.includes(site.ip));
      const v6Ip = v6.text ? parseLookup(v6.text).ip : null;
      add('Site só em IPv6 não vê o meu', !v6Ip || !mine.includes(v6Ip), v6Ip ? 'o proxy tem IPv6' : 'não abre pelo proxy');
      add('País', site?.country === proxy.last_country, site?.country);
      add('Fuso', normalizeTimezone(seen.timezone) === expected.timezone, seen.timezone);
      add('navigator.language', seen.language === expected.language && seen.intlLocale === expected.language, seen.language);
      const header = seen.headers['accept-language'] ?? '';
      add('Accept-Language', header.split(',')[0] === expected.language, header);

      const text = JSON.stringify(rtc);
      add('WebRTC sem meu IP', mentions(text, mine).length === 0 && lab.stunPackets === 0,
        `${rtc.candidates.length} candidatos, ${lab.stunPackets} pacotes diretos`);
      for (const [name, resolvers] of Object.entries(dns)) {
        const leaked = resolvers.filter((r) => myResolvers.has(r.asn));
        // Sem resposta: ninguém perguntou o nome. Na página isso não pode ser: o nome foi usado.
        const answered = resolvers.length > 0 || name !== 'página';
        add(`DNS (${name})`, leaked.length === 0 && answered,
          resolvers.length ? [...new Set(resolvers.map((r) => `${r.asn} (${r.country})`))].join(', ') : 'ninguém consultou');
      }
      if (options.site && engine === DEFAULT_ENGINE) {
        const page = await browserLauncher.getContext(id).newPage();
        await page.goto('https://ipleak.net/', { timeout: 40000 });
        await page.waitForTimeout(8000);
        const body = await page.innerText('body');
        add('Página do ipleak.net sem meu IP', body.includes(proxy.last_ip) && mentions(body, mine).length === 0);
      }
      await lab.ask('login', [login]);
      await scan(userDataDir);
    } finally {
      await session.close();
    }

    session = await open(id);
    try {
      add('Reabrir: login mantido', session.seen.cookie.includes(`login=${login}`));
      add('Reabrir: mesmo fuso', normalizeTimezone(session.seen.timezone) === expected.timezone, session.seen.timezone);
      await scan(userDataDir);
    } finally {
      await session.close();
    }

    // Queda: o mesmo proxy, por uma linha que dá para cortar. Fuso à mão, para não testar de novo.
    const relay = await startRelay(connection);
    const falling = await profileManager.createProfile('Queda', formatProxy({ ...connection, host: '127.0.0.1', port: relay.port }), {
      engine, fingerprint_config: { timezoneId: expected.timezone, locale: expected.language },
    });
    try {
      session = await open(falling.id);
    } catch (error) {
      await relay.cut();
      throw error;
    }
    try {
      await scan(falling.userDataDir);
      const before = await session.lab.ask('get', [SITE]);
      const ip = before.text ? parseLookup(before.text).ip : null;
      await relay.cut();
      const after = [
        await session.lab.ask('get', [SITE, 8000]),
        await session.lab.ask('get', [`${SITE}?de-novo`, 8000]),
        await session.lab.ask('get', ['https://ipv4.ipleak.net/json/', 8000]), // site novo, sem conexão aberta
      ];
      add('Queda do proxy: página dá erro', ip === proxy.last_ip && after.every((r) => r.error), after.map((r) => r.error ?? r.status).join(', '));
      await scan(falling.userDataDir);
    } finally {
      await session.close();
      await relay.cut();
    }

    const { host, port } = connection;
    const outside = watcher.remotes(pids).filter((remote) => remote !== `${host}:${port}`);
    add('Nenhuma conexão fora do proxy (TCP, IPv4 e IPv6)', outside.length === 0, outside.join(', ') || `${pids.size} processos vigiados`);
    const exposed = commandLines.some((line) => [connection.password, connection.username].some((s) => s && line.includes(s)));
    add('Senha fora da linha de comando', !exposed);
  }

  /** Sem proxy, cada medição precisa acusar. Se não acusar, o "passou" dela não vale nada. */
  async function control(engine) {
    const add = (check, ok, detail = '') => results.push({ engine, type: 'sem proxy', check, ok, detail });
    const { id, userDataDir } = await profileManager.createProfile('Controle', null, { engine });
    const session = await open(id);
    try {
      const pids = new Set((await browserProcesses(userDataDir)).map((p) => p.ProcessId));
      const { lookup, v6, rtc, dns } = await provoke(session.lab);
      add('vê meu IP', mine.includes(parseLookup(lookup.text).ip));
      add('vê meu IPv6', Boolean(v6.text) && mine.includes(parseLookup(v6.text).ip));
      add('WebRTC aparece', rtc.candidates.length > 0, `${rtc.candidates.length} candidatos, ${session.lab.stunPackets} pacotes; meu IP em ${mentions(JSON.stringify(rtc), mine).length}`);
      for (const [name, resolvers] of Object.entries(dns)) {
        // O Fingerprint ignora a dica até sem proxy: nele, "ninguém consultou" não prova nada.
        const ignored = engine === FINGERPRINT_ENGINE && name === 'dns-prefetch' && !resolvers.length;
        add(`DNS (${name}) aparece`, ignored || resolvers.some((r) => myResolvers.has(r.asn)), ignored ? 'este navegador ignora a dica' : `${resolvers.length} consultas`);
      }
      const remotes = watcher.remotes(pids);
      add('vigia vê conexões diretas', remotes.length > 0, `${remotes.length} destinos`);
      add('vigia vê tentativa em IPv6', remotes.some((r) => r.startsWith(`[${NOWHERE_V6}]`)));
    } finally {
      await session.close();
    }
  }

  try {
    // Quem resolve nomes para esta máquina: é o que não pode aparecer nos perfis com proxy.
    const id = await newDnsId();
    await Promise.allSettled(dnsNames(id).map((name) => getJson(`https://${name}/`, { timeout: 6000 })));
    for (const { asn } of await dnsResolvers(id)) myResolvers.add(asn);
    if (!myResolvers.size) throw new Error('Não consegui descobrir quem resolve o DNS desta máquina');

    const engines = Object.keys(LABEL).filter((e) => !options.engine || e === options.engine);
    if (engines.includes(FINGERPRINT_ENGINE) && !process.env.MOTOR_PATH) throw new Error('Defina MOTOR_PATH');
    const jobs = [];
    for (const connection of connections.filter((c) => !options.type || c.type === options.type)) {
      for (const engine of engines) jobs.push({ engine, type: connection.type, run: () => checkProxy(connection, engine) });
    }
    if (options.control) for (const engine of engines) jobs.push({ engine, type: 'sem proxy', run: () => control(engine) });
    if (!jobs.length) throw new Error('Nada para testar com essas opções');

    const worker = async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        try {
          await job.run();
        } catch (error) {
          results.push({ engine: job.engine, type: job.type, check: 'teste interrompido', ok: false, detail: error.message });
        }
      }
    };
    const workers = os.freemem() > ROOM_FOR_TWO ? 2 : 1;
    await Promise.all(Array.from({ length: workers }, worker));
  } finally {
    await browserLauncher.closeAll();
    await proxyService.stop();
    await watcher.stop();
    db.close();
    await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }

  for (const [key, group] of Map.groupBy(results, (r) => `${LABEL[r.engine]} + ${r.type}`)) {
    console.log(`\n== ${key}: ${group.filter((r) => r.ok).length} de ${group.length}`);
    for (const { check, ok, detail } of group) console.log(redact(`${ok ? '  ok   ' : '  FALHA'} ${check}${detail ? `: ${detail}` : ''}`));
  }
  for (const type of ['http', 'socks5']) if (!connections.some((c) => c.type === type)) console.log(`\n${type}: não testado, não há nenhum no arquivo`);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(redact(error.message));
  process.exitCode = 1;
});
