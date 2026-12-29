import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';

const json = (body, status = 200) => {
  const text = JSON.stringify(body);
  return `HTTP/1.1 ${status} X\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`;
};

/**
 * Proxy falso que também faz o papel do serviço de consulta: responde "proxy.reply"
 * a qualquer site pedido. Mude reply, status ou hang durante o teste.
 * "requests" guarda o texto de cada pedido que os sites receberiam.
 */
export async function startFakeProxy(t, { type = 'http', username, password, ...reply } = {}) {
  const proxy = { reply: { ip: '203.0.113.1', country_code: 'BR', timezone: { id: 'America/Sao_Paulo' }, ...reply }, status: 200, hang: false, hits: 0, active: 0, peak: 0, requests: [] };
  const sockets = new Set();

  const answer = async (socket) => {
    proxy.hits += 1;
    proxy.active += 1;
    proxy.peak = Math.max(proxy.peak, proxy.active);
    socket.on('close', () => { proxy.active -= 1; });
    proxy.requests.push(String((await once(socket, 'data'))[0]));
    if (!proxy.hang) setTimeout(() => socket.end(json(proxy.reply, proxy.status)), 30);
  };

  const server = type === 'http' ? http.createServer() : net.createServer(async (socket) => {
    const next = async () => (await once(socket, 'data'))[0];
    try {
      await next();
      socket.write(Buffer.from([5, username ? 2 : 0]));
      if (username) {
        const auth = await next();
        const end = 2 + auth[1];
        const ok = auth.toString('utf8', 2, end) === username && auth.toString('utf8', end + 1) === password;
        socket.write(Buffer.from([1, ok ? 0 : 1]));
        if (!ok) return socket.end();
      }
      await next();
      socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      await answer(socket);
    } catch { socket.destroy(); }
  });
  // Site sem HTTPS: o navegador pede direto ao proxy HTTP, sem abrir túnel.
  server.on('request', (req, res) => {
    proxy.requests.push(`${req.method} ${req.url}\r\nHost: ${req.headers.host}\r\nAccept-Language: ${req.headers['accept-language']}\r\n`);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(proxy.reply));
  });
  server.on('connect', (req, socket) => {
    const expected = username && `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    if (expected && req.headers['proxy-authorization'] !== expected) return socket.end('HTTP/1.1 407 X\r\n\r\n');
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    answer(socket).catch(() => socket.destroy());
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { sockets.forEach((s) => s.destroy()); server.close(); });

  proxy.port = server.address().port;
  proxy.text = `${type === 'socks5' ? 'socks5://' : ''}127.0.0.1:${proxy.port}${username ? `:${username}:${password}` : ''}`;
  return proxy;
}

/** Endereço http local: só passa na configuração porque é desta máquina. Quem responde é o proxy falso. */
export const FAKE_LOOKUP = 'http://127.0.0.1:9/';
