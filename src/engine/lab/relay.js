import { once } from 'node:events';
import net from 'node:net';

/**
 * Uma linha TCP até o proxy que dá para cortar: imita o proxy caindo no meio do uso.
 * Só escuta nesta máquina e não lê o que passa.
 */
export async function startRelay({ host, port }) {
  const sockets = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(port), host);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => { sockets.delete(socket); client.destroy(); upstream.destroy(); });
    }
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: server.address().port,
    /** Derruba as conexões abertas e recusa as novas. Pode chamar mais de uma vez. */
    async cut() {
      if (!server.listening) return;
      const closed = once(server, 'close');
      server.close();
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}
