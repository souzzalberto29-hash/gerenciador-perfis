import { anonymizeProxy, closeAnonymizedProxy } from 'proxy-chain';

/**
 * Sem automação ninguém digita a senha do proxy pelo usuário, e ela não pode ir
 * na linha de comando (qualquer programa da máquina a leria). Então todo proxy
 * com senha, HTTP ou SOCKS5, passa por uma ponte em 127.0.0.1.
 */
export async function openLocalProxy(proxy) {
  if (!proxy) return { server: null, close: async () => {} };
  if (!proxy.username) return { server: proxy.server, close: async () => {} };

  const [scheme, address] = proxy.server.split('://');
  const auth = `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password ?? '')}`;
  // socks5h: quem resolve o endereço dos sites é o proxy, não esta máquina.
  const server = await anonymizeProxy(`${scheme === 'socks5' ? 'socks5h' : scheme}://${auth}@${address}`);
  return {
    server,
    close: async () => { await closeAnonymizedProxy(server, true); },
  };
}
