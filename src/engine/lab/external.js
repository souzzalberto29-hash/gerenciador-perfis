import { once } from 'node:events';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const line = (label, pattern) => ({ label, pattern });

/**
 * Sites que mostram o que enxergam. `facts` são trechos do texto da página, só para resumir: os
 * sites mudam sem aviso, então o que vale é a foto e o texto completo. `wait` em segundos.
 */
export const SITES = [
  {
    id: 'sannysoft', name: 'Sannysoft (sinais de automação)', url: 'https://bot.sannysoft.com/', wait: 6,
    facts: [line('WebDriver', /WebDriver\s+\(New\)\s+(.+)/), line('Placa', /WebGL Renderer\s+(.+)/)],
  },
  {
    id: 'browserleaks-webgl', name: 'BrowserLeaks WebGL', url: 'https://browserleaks.com/webgl', wait: 8,
    facts: [line('Placa', /Unmasked Renderer[\s!]+(.+)/i), line('Max Vertex Uniform Vectors', /Max Vertex Uniform Vectors\s+(.+)/i)],
  },
  {
    id: 'browserleaks-canvas', name: 'BrowserLeaks Canvas', url: 'https://browserleaks.com/canvas', wait: 8,
    facts: [line('Assinatura', /Signature\s+(.+)/i), line('Raridade', /Uniqueness\s+(.+)/i)],
  },
  {
    id: 'browserleaks-webrtc', name: 'BrowserLeaks WebRTC', url: 'https://browserleaks.com/webrtc', wait: 10,
    facts: [line('Vazamento de IP', /WebRTC Leak Test\t[\s✔✖×!]*(.+)/i)],
  },
  {
    id: 'creepjs', name: 'CreepJS', url: 'https://abrahamjuliot.github.io/creepjs/', wait: 20,
    facts: [line('Parece sem janela', /(\d+% like headless)/i), line('Sem janela', /(\d+% headless)/i), line('Disfarce', /(\d+% stealth)/i)],
  },
  {
    id: 'fingerprint', name: 'Fingerprint.com', url: 'https://demo.fingerprint.com/playground', wait: 15,
    facts: [
      line('Navegador reconhecido', /browser_name: "(.+?)"/), line('Versão reconhecida', /browser_full_version: "(.+?)"/),
      line('Identificador do visitante', /visitor_id: "(.+?)"/), line('Robô', /^Bot\s+(.+)/im), line('Navegador adulterado', /Browser Tampering\s+(.+)/i), line('VPN', /^VPN\s+(.+)/im), line('Máquina virtual', /Virtual Machine\s+(.+)/i),
    ],
  },
  {
    id: 'pixelscan', name: 'Pixelscan', url: 'https://pixelscan.net/fingerprint-check', wait: 20,
    facts: [line('Resultado', /(your browser fingerprint is [^\n.]+|no masking detected|masking detected|[^\n]*inconsistent[^\n]*)/i)],
  },
];

export function pickSites(ids) {
  if (!ids?.length) return SITES;
  return ids.map((id) => SITES.find((site) => site.id === id)
    ?? (() => { throw new Error(`Site desconhecido: ${id}. Use: ${SITES.map((s) => s.id).join(', ')}`); })());
}

/** Resume o texto da página. `value: null` = o trecho não foi achado, e é preciso olhar a foto. */
export const readFacts = (site, text) => site.facts.map(({ label, pattern }) => (
  { label, value: pattern.exec(text)?.[1].trim().slice(0, 200) || null }));

/** Uma porta livre. Não pode ser 0: com 0 o Chromium liga navigator.webdriver, e estragaria a medição. */
export async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => { server.close(resolve); });
  return port;
}

async function photograph(page) {
  await page.bringToFront();
  const text = await page.evaluate(() => document.body?.innerText ?? '');
  // Página inteira, até um limite: a do CreepJS é enorme.
  const height = await page.evaluate(() => Math.min(document.documentElement.scrollHeight, 6000));
  const width = await page.evaluate(() => document.documentElement.clientWidth);
  const image = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: true, clip: { x: 0, y: 0, width, height }, timeout: 30000 });
  return { text, image };
}

async function collect(site, page) {
  if (!page) return { site, error: 'A aba não foi encontrada' };
  try {
    const { text, image } = await photograph(page);
    if (!text.trim() || page.url().startsWith('chrome-error:')) return { site, error: 'A página não abriu', image };
    return { site, text, image, facts: readFacts(site, text) };
  } catch (error) {
    return { site, error: error.message.split('\n')[0] };
  }
}

/**
 * Navegador comum, sem automação. Cada site abre e mede sozinho; a conexão que lê as páginas só
 * é feita depois que o último terminou, então nenhum deles a vê.
 */
export async function visitNative({ port, sites, progress = () => {}, seconds = (site) => site.wait }) {
  const base = `http://127.0.0.1:${port}`;
  const opened = [];
  for (const site of sites) {
    progress(site);
    const res = await fetch(`${base}/json/new?${encodeURIComponent(site.url)}`, { method: 'PUT' });
    if (!res.ok) throw new Error(`O navegador não abriu a aba (${res.status})`);
    opened.push((await res.json()).id);
    await sleep(seconds(site) * 1000);
  }
  const browser = await chromium.connectOverCDP(base);
  try {
    const pages = new Map();
    for (const page of browser.contexts().flatMap((context) => context.pages())) {
      const session = await page.context().newCDPSession(page);
      pages.set((await session.send('Target.getTargetInfo')).targetInfo.targetId, page);
      await session.detach();
    }
    const results = [];
    for (const [i, site] of sites.entries()) results.push(await collect(site, pages.get(opened[i])));
    return results;
  } finally {
    await browser.close(); // só desconecta: quem abriu o navegador o fecha
  }
}

/** Chromium do programa, para comparar. Aqui a automação está ligada, e os sites podem vê-la. */
export async function visitAutomated({ context, sites, progress = () => {}, seconds = (site) => site.wait }) {
  const results = [];
  for (const site of sites) {
    progress(site);
    const page = await context.newPage();
    await page.goto(site.url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await sleep(seconds(site) * 1000);
    results.push(await collect(site, page));
  }
  return results;
}

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Relatório numa página só. O texto dos sites entra escapado. */
export function renderReport({ title, details, lab, results }) {
  const list = (rows) => `<table>${rows.map(([a, b]) => `<tr><th>${escape(a)}</th><td>${escape(b)}</td></tr>`).join('')}</table>`;
  const sections = results.map(({ site, error, facts, text, imageFile }) => `<section><h2>${escape(site.name)}</h2>
<p><a href="${escape(site.url)}">${escape(site.url)}</a></p>
${error ? `<p class="bad">Não mediu: ${escape(error)}</p>` : list(facts.map(({ label, value }) => [label, value ?? 'não achei no texto, veja a foto']))}
${imageFile ? `<a href="${escape(imageFile)}"><img src="${escape(imageFile)}" alt="Foto de ${escape(site.name)}"></a>` : ''}
${text ? `<details><summary>Texto completo</summary><pre>${escape(text)}</pre></details>` : ''}</section>`).join('\n');
  const local = lab.error ? `<p class="bad">Não mediu: ${escape(lab.error)}</p>`
    : `<p>${lab.passed} de ${lab.total} regras.</p>${lab.failed.length ? list(lab.failed.map(({ id, detail }) => [id, detail])) : ''}`;
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>${escape(title)}</title>
<style>body{font:16px/1.5 system-ui;max-width:960px;margin:2rem auto;padding:0 1rem}th{text-align:left;padding-right:1rem;vertical-align:top}
img{max-width:100%;max-height:480px;object-fit:cover;object-position:top;border:1px solid #ccc}pre{white-space:pre-wrap;font-size:13px}.bad{color:#b00}section{border-top:1px solid #ccc;margin-top:2rem}</style>
<h1>${escape(title)}</h1>${list(details)}
<p><strong>Não compartilhe este relatório:</strong> ele mostra o IP usado. O resumo vem do texto de cada site e pode falhar quando o site muda: na dúvida, vale a foto.</p>
<section><h2>Laboratório local</h2>${local}</section>
${sections}</html>
`;
}
