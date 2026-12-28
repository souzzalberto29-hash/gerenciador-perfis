/** Perfil com deleted_at está na lixeira: continua no banco e no disco até ser apagado de vez. */
export function up(db) {
  db.exec('ALTER TABLE profiles ADD COLUMN deleted_at TEXT');
}
