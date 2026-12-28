import { ValidationError } from '../utils/errors.js';
import { PASSWORD_MASK } from '../utils/proxy.js';
import { isValidHost, isValidPort, splitProxy } from '../utils/proxyValidator.js';

/** Nenhuma mensagem daqui repete o valor recebido: ele pode conter a senha. */
const MAX_LENGTH = 1024;
const hasControlChars = (text) => /[\u0000-\u001f\u007f]/.test(text);

function readText(value, field) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ValidationError(`${field} deve ser texto`);
  const text = value.trim();
  if (text.length > MAX_LENGTH || hasControlChars(text)) throw new ValidationError(`${field} inválido`);
  return text;
}

/** Valida tipo, endereço e credenciais e devolve tudo no formato do banco. */
export function normalizeConnection(input) {
  const type = readText(input.type, 'tipo').toLowerCase() || 'http';
  if (!['http', 'socks5'].includes(type)) throw new ValidationError('tipo de proxy não aceito: use http ou socks5');
  const host = readText(input.host, 'endereço').toLowerCase();
  if (!isValidHost(host)) throw new ValidationError('endereço do proxy inválido');
  const port = String(input.port ?? '').trim();
  if (!isValidPort(port)) throw new ValidationError('porta do proxy inválida: use um número de 1 a 65535');

  const username = readText(input.username, 'usuário');
  const password = readText(input.password, 'senha');
  if (Boolean(username) !== Boolean(password)) throw new ValidationError('envie usuário e senha juntos, ou nenhum dos dois');
  if (username.includes(':')) throw new ValidationError('o usuário do proxy não pode ter ":"');
  if (password === PASSWORD_MASK) throw new ValidationError('a senha veio escondida (********): envie a senha de verdade');
  return { type, host, port: Number(port), username: username || null, password: password || null };
}

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Lê uma linha: "ip:porta", "ip:porta:usuario:senha" ou "usuario:senha@ip:porta",
 * com "http://" ou "socks5://" opcional na frente.
 */
export function parseProxyLine(text, defaultType = 'http') {
  if (typeof text !== 'string') throw new ValidationError('proxy deve ser texto');
  const line = text.trim();
  const scheme = line.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1].toLowerCase();
  if (scheme && !['http', 'socks5', 'socks5h'].includes(scheme)) {
    throw new ValidationError('tipo de proxy não aceito: use http ou socks5');
  }
  const type = scheme ? scheme.replace('socks5h', 'socks5') : defaultType;
  const address = scheme ? line.slice(scheme.length + 3) : line;

  const plain = splitProxy(address);
  // "http://ip:porta/": a barra no fim só sai quando não pode ser parte da senha.
  if (scheme && plain.username === undefined) plain.port = plain.port?.replace(/\/$/, '');
  const at = address.lastIndexOf('@');
  // A senha pode ter "@": só tenta o formato com "@" se o primeiro não servir.
  if (at > 0 && !(isValidHost(plain.host) && isValidPort(plain.port))) {
    const credentials = address.slice(0, at);
    const [host, port] = address.slice(at + 1).replace(/\/$/, '').split(':');
    const colon = credentials.indexOf(':');
    const user = colon < 0 ? credentials : credentials.slice(0, colon);
    const password = colon < 0 ? '' : credentials.slice(colon + 1);
    // Com "tipo://" é uma URL, em que %40 quer dizer "@".
    const read = scheme ? decode : (value) => value;
    return normalizeConnection({ type, host, port, username: read(user), password: read(password) });
  }
  if (plain.port === undefined) throw new ValidationError('formato não reconhecido: use ip:porta ou ip:porta:usuario:senha');
  if (plain.username === '') throw new ValidationError('envie usuário e senha juntos, ou nenhum dos dois');
  return normalizeConnection({ ...plain, type });
}

/** Só http e https. Usuário e senha embutidos no link não são aceitos. */
export function normalizeRotationUrl(value) {
  const text = readText(value, 'link de rotação');
  if (!text) return null;
  const url = URL.canParse(text) ? new URL(text) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ValidationError('link de rotação inválido: use um endereço http:// ou https://');
  }
  return url.href;
}

export function normalizeProxyName(value) {
  return readText(value, 'nome do proxy');
}
