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
