import { ValidationError } from '../utils/errors.js';

/**
 * Fingerprint básico: só user-agent e viewport.
 * A versão avançada entra aqui: novos campos na validação e em toContextOptions().
 *
 * userAgent null = usa o do próprio navegador (sempre coerente com a versão real).
 * viewport null  = a página acompanha o tamanho da janela.
 */
export const DEFAULT_FINGERPRINT = Object.freeze({
  userAgent: null,
  viewport: Object.freeze({ width: 1280, height: 720 }),
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isDimension = (v) => Number.isInteger(v) && v >= 100 && v <= 10000;

/** Aplica as mudanças sobre uma base e devolve um fingerprint completo e validado. */
export function buildFingerprint(changes = {}, base = DEFAULT_FINGERPRINT) {
  if (!isPlainObject(changes)) throw new ValidationError('fingerprint_config deve ser um objeto');

  const unknown = Object.keys(changes).filter((key) => !(key in DEFAULT_FINGERPRINT));
  if (unknown.length) {
    throw new ValidationError(`fingerprint_config: campo desconhecido: ${unknown.join(', ')}`);
  }

  const { userAgent, viewport } = { ...base, ...changes };

  if (userAgent !== null && (typeof userAgent !== 'string' || !userAgent.trim())) {
    throw new ValidationError('fingerprint_config.userAgent deve ser texto ou null');
  }
  if (viewport !== null && !(isDimension(viewport?.width) && isDimension(viewport?.height))) {
    throw new ValidationError('fingerprint_config.viewport deve ser null ou { width, height } entre 100 e 10000');
  }

  return {
    userAgent,
    viewport: viewport && { width: viewport.width, height: viewport.height },
  };
}

/** Traduz o fingerprint salvo para as opções de contexto do Playwright. */
export function toContextOptions({ userAgent, viewport }) {
  return { viewport, ...(userAgent ? { userAgent } : {}) };
}
