import { isIPv4 } from 'node:net';

function isValidHost(host) {
  // Só números e pontos: tem que ser um IP de verdade (recusa 999.1.1.1).
  if (/^[\d.]+$/.test(host)) return isIPv4(host);
  // Muitos fornecedores entregam um endereço no lugar do IP (ex.: gate.fornecedor.com).
  return /^[a-zA-Z0-9.-]+$/.test(host);
}

/** Diz se o proxy está em "ip:porta" ou "ip:porta:user:pass". A senha pode conter ":". */
export function isValidProxy(proxy) {
  if (typeof proxy !== 'string') return false;
  const [host, port, username, ...password] = proxy.trim().split(':');

  const validPort = /^\d+$/.test(port ?? '') && Number(port) >= 1 && Number(port) <= 65535;
  // Ou não tem credencial nenhuma, ou tem usuário e senha.
  const validAuth = username === undefined || (username !== '' && password.join(':') !== '');
  return isValidHost(host) && validPort && validAuth;
}
