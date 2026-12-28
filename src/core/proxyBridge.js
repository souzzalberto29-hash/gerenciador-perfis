import { anonymizeProxy, closeAnonymizedProxy, Server } from 'proxy-chain';

/** Endereço do proxy real para a ponte. Contém a senha: não escreva em log. */
function upstreamUrl({ server, username, password }) {
  // O "h" de socks5h faz o proxy resolver o endereço dos sites. Sem ele, a consulta
  // sairia desta máquina e revelaria ao provedor quais sites o perfil visita.
  const [, type, address] = server.match(/^(\w+):\/\/(.*)$/);
  const auth = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@` : '';
  return `${type === 'socks5' ? 'socks5h' : type}://${auth}${address}`;
}

/**
 * O Chromium não aceita SOCKS5 com usuário e senha. Nesse caso abrimos uma ponte
 * nesta máquina (só em 127.0.0.1): o navegador fala com ela sem senha, e ela fala
 * com o proxy real usando a senha. Os outros proxies vão direto.
 *
 * @returns {{ proxy: object|undefined, close: () => Promise<void> }}
 */
export async function openProxyBridge(proxy) {
  if (!proxy?.server.startsWith('socks5://') || !proxy.username) {
    return { proxy: proxy ?? undefined, close: async () => {} };
  }

  const server = await anonymizeProxy(upstreamUrl(proxy));
  return {
    proxy: { server },
    close: async () => {
      await closeAnonymizedProxy(server, true);
    },
  };
}

/**
 * Ponte para testar um proxy de qualquer tipo, com ou sem senha: quem testa só
 * precisa saber falar com um proxy HTTP local.
 *
 * @returns {{ port: number, close: () => Promise<void> }}
 */
export async function openTestBridge(proxy) {
  const upstreamProxyUrl = upstreamUrl(proxy);
  const bridge = new Server({
    host: '127.0.0.1',
    port: 0,
    prepareRequestFunction: () => ({ requestAuthentication: false, upstreamProxyUrl }),
  });
  await bridge.listen();
  return { port: bridge.port, close: () => bridge.close(true) };
}
