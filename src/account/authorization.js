import { createPublicKey, verify } from 'node:crypto';

/** Folga para o relógio do PC que é acertado sozinho. Mais que isso para trás é suspeito. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;

const isDate = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const isLimit = (value) => Number.isInteger(value) && value >= 0;

function hasExpectedShape(data) {
  return data?.versao === 1 && typeof data.empresa?.id === 'string' && typeof data.pessoa?.email === 'string'
    && isLimit(data.limites?.perfis) && isDate(data.emitida_em) && isDate(data.vale_ate)
    && (data.conta_valida_ate === null || isDate(data.conta_valida_ate));
}

/**
 * Lê a autorização ("conteúdo.assinatura", em base64url) que o servidor assinou.
 * @returns {object|null} null = alterada, assinada por outra chave ou feita para outra instalação
 */
export function readAuthorization(text, { publicKey, installation }) {
  const [content, signature, ...rest] = String(text).split('.');
  if (!content || !signature || rest.length) return null;
  if (!verify(null, Buffer.from(content), createPublicKey(publicKey), Buffer.from(signature, 'base64url'))) return null;
  const data = JSON.parse(Buffer.from(content, 'base64url').toString());
  return hasExpectedShape(data) && data.instalacao === installation ? data : null;
}

/**
 * Conta o tempo desde que a autorização chegou, em vez de comparar com a data do servidor:
 * o relógio de muito PC está errado, e isso não pode travar quem está com tudo em dia.
 *
 * @param {number} receivedAt relógio deste PC quando ela chegou
 * @returns {'active'|'offline'|'expired'} offline = precisa falar com o servidor; expired = conta vencida
 */
export function authorizationStatus(authorization, receivedAt, now = Date.now()) {
  const issuedAt = Date.parse(authorization.emitida_em);
  const elapsed = now - receivedAt;
  if (elapsed < -CLOCK_SLACK_MS || elapsed >= Date.parse(authorization.vale_ate) - issuedAt) return 'offline';
  const { conta_valida_ate: paidUntil } = authorization;
  return paidUntil !== null && issuedAt + Math.max(elapsed, 0) >= Date.parse(paidUntil) ? 'expired' : 'active';
}
