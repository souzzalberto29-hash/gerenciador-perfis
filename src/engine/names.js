import { ValidationError } from '../utils/errors.js';

export const DEFAULT_ENGINE = 'playwright';
export const FINGERPRINT_ENGINE = 'fingerprint-chromium';

/** Navegadores que um perfil pode escolher. */
export const PROFILE_ENGINES = [DEFAULT_ENGINE, FINGERPRINT_ENGINE];

export function normalizeEngine(engine) {
  if (!PROFILE_ENGINES.includes(engine)) {
    throw new ValidationError(`engine desconhecido: use ${PROFILE_ENGINES.join(' ou ')}`);
  }
  return engine;
}
