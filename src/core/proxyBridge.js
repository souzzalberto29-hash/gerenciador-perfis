import { anonymizeProxy, closeAnonymizedProxy } from 'proxy-chain';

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

  const address = proxy.server.slice('socks5://'.length);
  const auth = `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password)}`;
  // O "h" de socks5h faz o proxy resolver o endereço dos sites. Sem ele, a consulta
  // sairia desta máquina e revelaria ao provedor quais sites o perfil visita.
  const server = await anonymizeProxy(`socks5h://${auth}@${address}`);
  return {
    proxy: { server },
    close: async () => {
      await closeAnonymizedProxy(server, true);
    },
  };
}
