import { createHash, randomInt } from 'node:crypto';
import { ConflictError, ValidationError } from '../utils/errors.js';

export const MAX_SEED = 0x7fffffff;

export const isValidSeed = (seed) => Number.isInteger(seed) && seed >= 1 && seed <= MAX_SEED;

/** Semente que o perfil tinha antes de ela ser gravada no banco. Serve para importar JSON antigo. */
export function seedFromProfileId(profileId) {
  const seed = createHash('sha256').update(String(profileId)).digest().readUInt32BE(0) & MAX_SEED;
  return seed || 1; // zero poderia ser lido como "sem semente"
}

/** Sorteia uma semente que ainda não está em uso. */
export function randomSeed(isUsed) {
  let seed;
  do seed = randomInt(1, MAX_SEED + 1); while (isUsed(seed));
  return seed;
}

/**
 * Semente pedida pelo JSON de um perfil exportado. JSON antigo não a traz: vale a que saía do id.
 * Devolve undefined se o arquivo não tem nem semente nem id.
 */
export function seedFromExport({ seed, id }) {
  if (seed === undefined) return typeof id === 'string' && id ? seedFromProfileId(id) : undefined;
  if (!isValidSeed(seed)) throw new ValidationError(`importação: seed deve ser um número inteiro de 1 a ${MAX_SEED}`);
  return seed;
}

/** A semente do perfil, ou um erro: abrir sem ela trocaria a identidade em silêncio. */
export function requireSeed({ id, seed }) {
  if (isValidSeed(seed)) return seed;
  throw new ConflictError(
    `O perfil ${id} está sem semente de identidade válida e não foi aberto, para não aparecer como outra pessoa`,
    'PROFILE_WITHOUT_SEED',
  );
}
