import { createHash } from 'node:crypto';

/** Semente fixa por perfil: o mesmo perfil gera sempre a mesma identidade, sem gravar nada no banco. */
export function seedFromProfileId(profileId) {
  const seed = createHash('sha256').update(String(profileId)).digest().readUInt32BE(0) & 0x7fffffff;
  return seed || 1; // zero poderia ser lido como "sem semente"
}
