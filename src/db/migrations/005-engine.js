/** Navegador de cada perfil. engine_version é a última versão que abriu a pasta dele. */
export function up(db) {
  db.exec(`
    ALTER TABLE profiles ADD COLUMN engine TEXT NOT NULL DEFAULT 'playwright';
    ALTER TABLE profiles ADD COLUMN engine_version TEXT;
  `);
}
