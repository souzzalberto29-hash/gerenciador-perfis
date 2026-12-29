import dgram from 'node:dgram';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';

const FILES = { '/': ['remote.html', 'text/html'], '/remote.js': ['remote.js', 'text/javascript'] };
/** A página pergunta de novo depois disto, para o pedido não ficar pendurado. */
const POLL_MS = 10000;

/**
 * Site local com uma página que obedece a comandos. Serve para medir a rede de um navegador
 * aberto sem automação: não usa porta de depuração. Endereços 127.0.0.1 não passam pelo proxy,
 * então os comandos continuam chegando mesmo com o proxy fora do ar.
 */
export async function startRemoteLab() {
  const waiting = new Map(); // id -> { resolve, reject }
  const queue = [];
  let poll = null; // resposta aberta, à espera de um comando
  let lastId = 0;
  let stunPackets = 0;

  const stun = dgram.createSocket('udp4');
  stun.on('message', () => { stunPackets += 1; });
  stun.bind(0, '127.0.0.1');
  await once(stun, 'listening');

  const json = (res, value) => res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(value));
  const flush = () => {
    if (!poll || !queue.length) return;
    const { res, timer } = poll;
    clearTimeout(timer);
    poll = null;
    json(res, queue.shift());
  };

  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://lab');
    try {
      if (pathname === '/headers') return json(res, req.headers);
      if (pathname === '/next') {
        const mine = { res, timer: setTimeout(() => { if (poll === mine) poll = null; json(res, {}); }, POLL_MS) };
        poll = mine;
        res.on('close', () => { clearTimeout(mine.timer); if (poll === mine) poll = null; });
        return flush();
      }
      if (pathname === '/answer') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { id, value, error } = JSON.parse(Buffer.concat(chunks).toString());
        if (error) waiting.get(id)?.reject(new Error(`A página falhou: ${error}`));
        else waiting.get(id)?.resolve(value);
        return res.writeHead(204).end();
      }
      const [file, type] = FILES[pathname] ?? [];
      if (!file) return res.writeHead(404).end();
      return res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' })
        .end(await fs.readFile(new URL(`page/${file}`, import.meta.url)));
    } catch (error) {
      return res.writeHead(500).end(String(error));
    }
  });
  server.listen(0, '127.0.0.1'); // só nesta máquina
  await once(server, 'listening');

  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    stunUrl: `stun:127.0.0.1:${stun.address().port}`,
    get stunPackets() { return stunPackets; },
    /** Manda a página fazer algo e espera a resposta. */
    async ask(action, args = [], timeoutMs = 45000) {
      const id = lastId += 1;
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          waiting.set(id, { resolve, reject });
          timer = setTimeout(reject, timeoutMs, new Error(`A página não respondeu a tempo (${action})`));
          queue.push({ id, action, args });
          flush();
        });
      } finally {
        clearTimeout(timer);
        waiting.delete(id);
      }
    },
    close() {
      server.closeAllConnections();
      server.close();
      stun.close();
    },
  };
}
