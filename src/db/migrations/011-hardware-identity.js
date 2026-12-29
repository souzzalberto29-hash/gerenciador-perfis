/**
 * Identidade de hardware guardada na primeira abertura, em JSON (src/engine/hardwareIdentity.js).
 * Quem já existe fica vazio: a próxima abertura guarda a que ele já mostra neste PC.
 */
export function up(db) {
  db.exec('ALTER TABLE profiles ADD COLUMN hardware_identity TEXT');
}
