import { ValidationError } from './errors.js';

/**
 * Converte "ip:porta" ou "ip:porta:usuario:senha" para o formato do Playwright.
 * Retorna null quando não há proxy. A senha pode conter ":".
 */
export function parseProxy(proxy) {
  if (proxy === null || proxy === undefined || proxy === '') return null;
  if (typeof proxy !== 'string') throw new ValidationError('proxy deve ser texto ou null');

  const [host, port, username, ...rest] = proxy.trim().split(':');
  const password = rest.join(':');
  const portNumber = Number(port);

  const validHost = /^[a-zA-Z0-9.-]+$/.test(host);
  const validPort = /^\d+$/.test(port ?? '') && portNumber >= 1 && portNumber <= 65535;
  // Ou não tem credencial nenhuma, ou tem usuário e senha.
  const validAuth = username === undefined || (username !== '' && password !== '');

  if (!validHost || !validPort || !validAuth) {
    // Não repete o valor recebido: ele pode conter a senha.
    throw new ValidationError('proxy inválido: use "ip:porta" ou "ip:porta:usuario:senha"');
  }

  const parsed = { server: `http://${host}:${portNumber}` };
  return username === undefined ? parsed : { ...parsed, username, password };
}
