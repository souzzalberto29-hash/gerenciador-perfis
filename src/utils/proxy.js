import { ValidationError } from './errors.js';
import { isValidProxy } from './proxyValidator.js';

/**
 * Converte "ip:porta" ou "ip:porta:usuario:senha" para o formato do Playwright.
 * Retorna null quando não há proxy. A senha pode conter ":".
 */
export function parseProxy(proxy) {
  if (proxy === null || proxy === undefined || proxy === '') return null;
  if (typeof proxy !== 'string') throw new ValidationError('proxy deve ser texto ou null');
  if (!isValidProxy(proxy)) {
    // Não repete o valor recebido: ele pode conter a senha.
    throw new ValidationError('proxy inválido: use "ip:porta" ou "ip:porta:usuario:senha"');
  }

  const [host, port, username, ...password] = proxy.trim().split(':');
  const parsed = { server: `http://${host}:${Number(port)}` };
  return username === undefined ? parsed : { ...parsed, username, password: password.join(':') };
}
