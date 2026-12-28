import { v4 as uuidv4 } from 'uuid';
import { createProxySecrets } from '../../proxy/secrets.js';
import { isValidProxy, splitProxy } from '../../utils/proxyValidator.js';

const TABLE = `
  -- "password" e "rotation_url" são segredos: só src/proxy/secrets.js lê e grava essas colunas.
  CREATE TABLE proxies (
    id                    TEXT PRIMARY KEY,           -- UUID v4
    type                  TEXT NOT NULL CHECK (type IN ('http', 'socks5')),
    host                  TEXT NOT NULL,              -- em minúsculas
    port                  INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
    username              TEXT,
    password              TEXT,
    rotation_url          TEXT,
    name                  TEXT NOT NULL DEFAULT '',
    tags                  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
    last_test_at          TEXT,                       -- último teste, com ou sem sucesso
    last_test_ok          INTEGER CHECK (last_test_ok IN (0, 1)),
    last_test_error       TEXT,
    last_success_at       TEXT,                       -- os campos abaixo são deste teste
    last_ip               TEXT,
    last_country          TEXT,                       -- ISO 3166, duas letras
    previous_country      TEXT,                       -- país do teste com sucesso anterior
    last_timezone         TEXT,
    last_latency_ms       INTEGER,
    rotation_requested_at TEXT,                       -- depois disto, last_ip pode não valer mais
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL
  );

  -- Sem UNIQUE: o que diferencia dois proxies pode ser só a senha, que um dia será
  -- criptografada. Quem evita duplicados é o ProxyStore.
  CREATE INDEX idx_proxies_address ON proxies (host, port);

  -- RESTRICT: apagar um proxy em uso deixaria o perfil sair pelo IP real.
  ALTER TABLE profiles ADD COLUMN proxy_id TEXT REFERENCES proxies (id) ON DELETE RESTRICT;
  CREATE INDEX idx_profiles_proxy_id ON profiles (proxy_id);
`;

/** Cria o cadastro de proxies e leva para lá o texto que ficava em cada perfil. */
export function up(db) {
  db.exec(TABLE);
  const secrets = createProxySecrets(db);
  const insert = db.prepare(`
    INSERT INTO proxies (id, type, host, port, username, created_at, updated_at)
    VALUES (@id, @type, @host, @port, @username, @now, @now)
  `);
  const link = db.prepare('UPDATE profiles SET proxy_id = ? WHERE id = ?');
  const now = new Date().toISOString();
  const idByProxy = new Map();

  for (const profile of db.prepare('SELECT id, name, proxy FROM profiles ORDER BY rowid').all()) {
    if (!profile.proxy) continue;
    if (!isValidProxy(profile.proxy)) {
      // Seguir sem o proxy faria o perfil sair pelo IP real. O valor não vai na mensagem: pode ter senha.
      throw new Error(`O proxy do perfil "${profile.name}" (${profile.id}) está ilegível. Nada foi alterado no banco.`);
    }
    const { type, host, port, username = null, password } = splitProxy(profile.proxy);
    const proxy = { type, host: host.toLowerCase(), port: Number(port), username };
    const key = JSON.stringify([...Object.values(proxy), password]);
    if (!idByProxy.has(key)) {
      const id = uuidv4();
      insert.run({ id, ...proxy, now });
      secrets.write(id, { password: username === null ? null : password });
      idByProxy.set(key, id);
    }
    link.run(idByProxy.get(key), profile.id);
  }

  db.exec('ALTER TABLE profiles DROP COLUMN proxy');
}
