/**
 * Proxies comprados pelo programa. O id é o do nosso servidor; a senha fica em proxies, criptografada.
 * purchase_orders guarda para qual perfil vai a compra, até ela chegar.
 */
export function up(db) {
  db.exec(`
    CREATE TABLE purchases (
      id         TEXT PRIMARY KEY,
      proxy_id   TEXT NOT NULL UNIQUE REFERENCES proxies(id) ON DELETE CASCADE,
      kind       TEXT NOT NULL,
      country    TEXT NOT NULL,
      expired    INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE purchase_orders (
      id         TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE
    );
  `);
}
