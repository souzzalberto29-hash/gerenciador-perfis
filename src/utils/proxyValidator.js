import { isIPv4 } from 'node:net';

export function isValidHost(host) {
  if (typeof host !== 'string') return false;
  // Só números e pontos: tem que ser um IP de verdade (recusa 999.1.1.1).
  if (/^[\d.]+$/.test(host)) return isIPv4(host);
  // Muitos fornecedores entregam um endereço no lugar do IP (ex.: gate.fornecedor.com).
  return /^[a-zA-Z0-9.-]+$/.test(host);
}

export function isValidPort(port) {
  return /^\d+$/.test(port ?? '') && Number(port) >= 1 && Number(port) <= 65535;
}

/** Separa as partes do texto, sem validar. Sem "socks5://" na frente, é HTTP. */
export function splitProxy(proxy) {
  const [, type = 'http', address] = proxy.trim().match(/^(?:(http|socks5):\/\/)?(.*)$/is);
  const [host, port, username, ...password] = address.split(':');
  return { type: type.toLowerCase(), host, port, username, password: password.join(':') };
}

/** Diz se o proxy está em "[tipo://]ip:porta[:user:pass]". A senha pode conter ":". */
export function isValidProxy(proxy) {
  if (typeof proxy !== 'string') return false;
  const { host, port, username, password } = splitProxy(proxy);
  // Ou não tem credencial nenhuma, ou tem usuário e senha.
  const validAuth = username === undefined || (username !== '' && password !== '');
  return isValidHost(host) && isValidPort(port) && validAuth;
}
