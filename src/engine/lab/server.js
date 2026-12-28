import dgram from 'node:dgram';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'page');
const FILES = {
  '/': 'index.html', '/frame.html': 'frame.html', '/collect.js': 'collect.js', '/page.js': 'page.js', '/worker.js': 'worker.js',
};
const HINTS = 'Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version, Sec-CH-UA-Arch, Sec-CH-UA-Bitness';

/**
 * Site local do laboratório. A própria página mede e envia o resultado, então
 * serve para qualquer navegador, inclusive os abertos sem automação.
 */
export async function startLab({ id = 'lab', port = 0 } = {}) {
  let resolveReport;
  const report = new Promise((resolve) => { resolveReport = resolve; });
  let navigation = null;
  let stunPackets = 0;

  const stun = dgram.createSocket('udp4');
  stun.on('message', () => { stunPackets += 1; });
  stun.bind(0, '127.0.0.1');
  await once(stun, 'listening');

  const json = (res, value) => res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(value));
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://lab');
    try {
      if (pathname === '/headers') return json(res, req.headers);
      if (pathname === '/info') return json(res, { id, stunPort: stun.address().port });
      if (pathname === '/report') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        resolveReport(JSON.parse(Buffer.concat(chunks).toString()));
        return res.writeHead(204).end();
      }
      const file = FILES[pathname];
      if (!file) return res.writeHead(404).end();
      if (pathname === '/') navigation = req.headers;
      const type = file.endsWith('.html') ? 'text/html' : 'text/javascript';
      return res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'accept-ch': HINTS })
        .end(await fs.readFile(path.join(PAGE_DIR, file)));
    } catch (error) {
      return res.writeHead(500).end(String(error));
    }
  });
  server.listen(port, '127.0.0.1'); // só nesta máquina
  await once(server, 'listening');

  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    port: server.address().port,
    async result(timeoutMs = 45000) {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(reject, timeoutMs, new Error('O navegador não enviou o resultado a tempo'));
      });
      try {
        const data = await Promise.race([report, timeout]);
        if (data.error) throw new Error(`A página falhou: ${data.error}`);
        return { ...data, navigation, stunPackets };
      } finally {
        clearTimeout(timer);
      }
    },
    close() {
      server.closeAllConnections();
      server.close();
      stun.close();
    },
  };
}
