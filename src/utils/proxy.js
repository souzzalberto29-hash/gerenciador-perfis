import { ValidationError } from './errors.js';
import { isValidProxy, splitProxy } from './proxyValidator.js';

/**
 * Converte "ip:porta" ou "ip:porta:usuario:senha" para o formato do Playwright.
 * Com "socks5://" na frente é SOCKS5; sem nada (ou com "http://") é HTTP.
 * Retorna null quando não há proxy. A senha pode conter ":".
 */
export function parseProxy(proxy) {
  if (proxy === null || proxy === undefined || proxy === '') return null;
  if (typeof proxy !== 'string') throw new ValidationError('proxy deve ser texto ou null');
  if (!isValidProxy(proxy)) {
    // Não repete o valor recebido: ele pode conter a senha.
    throw new ValidationError(
      'proxy inválido: use "ip:porta" ou "ip:porta:usuario:senha" (para SOCKS5, comece com "socks5://")',
    );
  }

  const { type, host, port, username, password } = splitProxy(proxy);
  const parsed = { server: `${type}://${host}:${Number(port)}` };
  return username === undefined ? parsed : { ...parsed, username, password };
}

/** Aparece no lugar da senha nas listagens. Devolvida num PUT, significa "a mesma senha". */
export const PASSWORD_MASK = '********';

/** Monta o texto que o parseProxy entende. Sem usuário, não há senha. */
export function formatProxy({ type, host, port, username, password }) {
  const prefix = type === 'socks5' ? 'socks5://' : '';
  const credentials = username ? `:${username}:${password}` : '';
  return `${prefix}${host}:${port}${credentials}`;
}

/**
 * O texto para colar em outro programa: "tipo://usuario:senha@ip:porta". Diz sempre o tipo, porque
 * sem ele SOCKS5 seria lido como HTTP. O Ads Organize e a nossa importação entendem este formato.
 */
export function formatProxyUrl({ type, host, port, username, password }) {
  const credentials = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@` : '';
  return `${type}://${credentials}${host}:${port}`;
}

/** O mesmo texto, com a senha escondida. */
export function maskProxy(proxy) {
  if (!proxy) return null;
  const parts = splitProxy(proxy);
  return formatProxy({ ...parts, password: PASSWORD_MASK });
}
