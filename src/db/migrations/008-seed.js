import { createHash } from 'node:crypto';

/**
 * Cópia da conta usada antes de a semente ir para o banco. É de propósito que não vem de
 * src/engine/seed.js: se aquele arquivo mudar um dia, esta migração continua igual.
 */
function seedBeforeColumn(profileId) {
  const seed = createHash('sha256').update(String(profileId)).digest().readUInt32BE(0) & 0x7fffffff;
  return seed || 1;
}

/**
 * Semente da identidade do perfil no navegador. Quem já existe, inclusive na lixeira, fica com a
 * que já usava. Sem índice único: duas sementes antigas iguais, embora raríssimas, travariam o banco.
 */
export function up(db) {
  db.exec(`
    ALTER TABLE profiles ADD COLUMN seed INTEGER
      CHECK (seed IS NULL OR (typeof(seed) = 'integer' AND seed BETWEEN 1 AND 2147483647));
    CREATE INDEX idx_profiles_seed ON profiles (seed);
  `);
  const setSeed = db.prepare('UPDATE profiles SET seed = ? WHERE id = ?');
  for (const id of db.prepare('SELECT id FROM profiles').pluck().all()) setSeed.run(seedBeforeColumn(id), id);
}
