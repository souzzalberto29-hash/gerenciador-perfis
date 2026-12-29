/**
 * País com que o usuário aceita abrir perfis por este proxy. Diferente de last_country,
 * a mudança ainda não foi confirmada: o aviso não se perde se o programa for fechado.
 */
export function up(db) {
  db.exec(`
    ALTER TABLE proxies ADD COLUMN accepted_country TEXT;
    UPDATE proxies SET accepted_country = COALESCE(previous_country, last_country);
  `);
}
