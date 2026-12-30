import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import tls from 'node:tls';
import { openTestBridge } from '../core/proxyBridge.js';
import { normalizeTimezone } from '../core/region.js';
import { AppError } from '../utils/errors.js';
import { formatProxy, parseProxy } from '../utils/proxy.js';

/**
 * Serviço que diz o IP, o país e o fuso de quem pergunta. Troque com IP_LOOKUP_URL.
 * Comparação feita em 28/12/2026, nas páginas oficiais:
 *
 *   ipwho.is      HTTPS, sem chave, 1000/dia por IP, "commercial use allowed"  <- padrão
 *   get.geojs.io  HTTPS, sem chave, sem limite fixo, termos não falam de uso comercial
 *   country.is    HTTPS, sem chave, uso comercial liberado, mas não informa o fuso
 *   ip-api.com    grátis só sem HTTPS e sem uso comercial
 *   ipapi.co      grátis só para avaliação, não para produção
 *   ipinfo.io     exige chave e o plano grátis não informa o fuso
 *
 * O serviço vê o IP do proxy, não o desta máquina, e o limite conta por IP de saída.
 */
export const DEFAULT_LOOKUP_URL = 'https://ipwho.is/';

/**
 * Segunda opinião quando a consulta falha: pelo proxy, o site responde? É do Google, feito para isso,
 * e assim uma queda do serviço de consulta não impede ninguém de abrir os perfis.
 */
export const DEFAULT_PING_URL = 'https://www.gstatic.com/generate_204';

const MAX_BODY_BYTES = 64 * 1024;

/** O proxy não funcionou. A mensagem é fixa: nunca traz endereço, usuário ou senha. */
export class ProxyTestError extends Error {}

/** Falhou o serviço de consulta, não o proxy. */
export class IpLookupError extends AppError {
  constructor(message) {
    super(message, { status: 502, code: 'IP_LOOKUP_FAILED' });
  }
}

/** Só HTTPS: sem ele, o próprio proxy poderia inventar a resposta. HTTP só nesta máquina (testes). */
export function isValidLookupUrl(value) {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname, username } = new URL(value);
  return !username && (protocol === 'https:' || (protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(hostname)));
}

/** Respostas que a ponte (proxy-chain) dá quando não consegue passar pelo proxy. */
const TUNNEL_ERRORS = {
  504: 'O proxy demorou demais para responder',
  593: 'O endereço do proxy não foi encontrado',
  594: 'O proxy recusou a conexão (endereço ou porta errados, ou fora do ar)',
  595: 'O proxy derrubou a conexão',
  597: 'O proxy recusou o usuário ou a senha',
};

/** Abre um túnel até o serviço, passando pela ponte e pelo proxy. */
function openTunnel({ port, target, signal }) {
  return new Promise((resolve, reject) => {
    const authority = `${target.hostname}:${target.port || (target.protocol === 'https:' ? 443 : 80)}`;
    const request = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: authority, agent: false, signal });
    request.on('error', () => reject(new ProxyTestError('Não foi possível conectar pelo proxy')));
    request.on('connect', (response, socket) => {
      if (response.statusCode === 200) return resolve(socket);
      socket.destroy();
      reject(new ProxyTestError(TUNNEL_ERRORS[response.statusCode] ?? 'O proxy não conseguiu abrir a conexão'));
    });
    request.end();
  });
}

/** Faz o pedido dentro do túnel e devolve o texto da resposta. */
function readThrough({ socket, target, signal }) {
  const secure = target.protocol === 'https:';
  const servername = isIP(target.hostname) ? '' : target.hostname;
  return new Promise((resolve, reject) => {
    // Cair aqui com o túnel já aberto é culpa do caminho: conexão cortada ou certificado trocado.
    const broken = () => reject(new ProxyTestError('A conexão pelo proxy abriu, mas falhou no meio do caminho'));
    // Sem "agent": com ele (mesmo false) o Node ignora o createConnection e conecta por fora do proxy.
    const request = (secure ? https : http).get(target, {
      signal,
      headers: { accept: 'application/json', 'user-agent': 'gerenciador-perfis' },
      createConnection: () => (secure ? tls.connect({ socket, servername }) : socket),
    }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        reject(new IpLookupError(response.statusCode === 429
          ? 'O serviço de consulta de IP atingiu o limite de pedidos. Tente mais tarde.'
          : `O serviço de consulta de IP respondeu com erro ${response.statusCode}`));
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(new IpLookupError('O serviço de consulta de IP mandou uma resposta grande demais'));
          response.destroy();
        }
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      response.on('error', broken);
    });
    request.on('error', broken);
  });
}

/** Entende os nomes de campo dos serviços mais comuns. Só o IP é obrigatório. */
export function parseLookup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  const ip = data?.ip ?? data?.query;
  if (data?.success === false || typeof ip !== 'string' || !isIP(ip)) {
    throw new IpLookupError('O serviço de consulta de IP não informou o IP');
  }
  const country = data.country_code ?? data.countryCode ?? data.country;
  return {
    ip: ip.toLowerCase(),
    country: /^[a-z]{2}$/i.test(country) ? country.toUpperCase() : null,
    timezone: normalizeTimezone(data.timezone?.id ?? data.timezone),
  };
}

/**
 * Descobre por onde o proxy sai para a internet.
 * @returns {Promise<{ ip: string, country: string|null, timezone: string|null, latencyMs: number }>}
 *   latencyMs: do início da conexão até a resposta completa
 */
export async function lookupExitIp({ connection, lookupUrl, timeoutMs, signal }) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = AbortSignal.any([timeout, signal]);
  const target = new URL(lookupUrl);
  const bridge = await openTestBridge(parseProxy(formatProxy(connection)));
  let socket;
  try {
    const start = performance.now();
    socket = await openTunnel({ port: bridge.port, target, signal: combined });
    const text = await readThrough({ socket, target, signal: combined });
    const latencyMs = Math.round(performance.now() - start);
    return { ...parseLookup(text), latencyMs };
  } catch (error) {
    if (timeout.aborted && !signal.aborted) throw new ProxyTestError(`O proxy não respondeu em ${timeoutMs / 1000} segundos`);
    throw error;
  } finally {
    socket?.destroy();
    await bridge.close();
  }
}

/** O proxy leva a algum lugar? Vale qualquer resposta do site. */
export async function pingProxy({ connection, pingUrl, timeoutMs, signal }) {
  try {
    await lookupExitIp({ connection, lookupUrl: pingUrl, timeoutMs, signal });
  } catch (error) {
    if (error instanceof ProxyTestError) return false;
    if (!(error instanceof IpLookupError)) throw error;
  }
  return true;
}
