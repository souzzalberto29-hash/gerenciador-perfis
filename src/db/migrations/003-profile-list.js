/** O que a lista de perfis mostra: número curto, grupo e quando o perfil abriu pela última vez. */
export function up(db) {
  db.exec(`
    ALTER TABLE profiles ADD COLUMN number INTEGER;                    -- 1, 2, 3... na ordem de criação
    ALTER TABLE profiles ADD COLUMN group_name TEXT NOT NULL DEFAULT ''; -- vazio = sem grupo
    ALTER TABLE profiles ADD COLUMN last_opened_at TEXT;
  `);
  const setNumber = db.prepare('UPDATE profiles SET number = ? WHERE id = ?');
  const ids = db.prepare('SELECT id FROM profiles ORDER BY created_at, rowid').pluck().all();
  ids.forEach((id, i) => setNumber.run(i + 1, id));
  db.exec('CREATE UNIQUE INDEX idx_profiles_number ON profiles (number)');
}
