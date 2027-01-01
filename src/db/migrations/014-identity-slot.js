/**
 * A combinação de núcleos, memória e toque do perfil (src/engine/slots.js), escolhida ao criar.
 * Quem já existe fica vazio e continua com a identidade que sempre teve.
 */
export function up(db) {
  db.exec('ALTER TABLE profiles ADD COLUMN identity_slot INTEGER');
}
