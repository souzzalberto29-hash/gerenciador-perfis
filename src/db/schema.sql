-- Metadados dos perfis. Cookies, cache e logins ficam na pasta de cada perfil.
CREATE TABLE IF NOT EXISTS profiles (
  id                 TEXT PRIMARY KEY,              -- UUID v4
  name               TEXT NOT NULL,
  proxy              TEXT,                          -- "ip:porta" ou "ip:porta:usuario:senha"
  userDataDir        TEXT NOT NULL UNIQUE,          -- relativo à pasta de perfis (permite mover o projeto)
  fingerprint_config TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(fingerprint_config)),
  tags               TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
  notes              TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,                 -- ISO 8601, UTC
  updated_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_profiles_created_at ON profiles (created_at);
