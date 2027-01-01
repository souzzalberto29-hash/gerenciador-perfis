import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import Database from 'better-sqlite3';
import { DEFAULT_FINGERPRINT } from '../src/core/fingerprint.js';
import { openDatabase } from '../src/db/database.js';
import { MIGRATIONS } from '../src/db/migrations/index.js';
import { up as toClearcote } from '../src/db/migrations/010-clearcote.js';
import { seedFromProfileId } from '../src/engine/seed.js';
import { ProxyStore } from '../src/proxy/ProxyStore.js';
import { startTestBackend } from './helpers.js';

/** O banco como a versão 1.0.0 criava. Não atualize: é o passado. */
const SCHEMA_1_0_0 = `
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, proxy TEXT, userDataDir TEXT NOT NULL UNIQUE,
  fingerprint_config TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(fingerprint_config)),
  tags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags)),
  notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_profiles_created_at ON profiles (created_at);`;

const OLD_PROXIES = [null, '1.2.3.4:80', '1.2.3.4:80:maria:se:nh@', 'socks5://Gate.Site.com:1080:u:p', '1.2.3.4:80:maria:se:nh@', '1.2.3.4:80:maria:outra'];

// Apagadas no fim do arquivo, e não de cada teste: antes disso o servidor ainda usa a pasta.
const tempDirs = [];
after(() => tempDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));

function createOldDatabase(t, proxies = OLD_PROXIES) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perfis-migra-'));
  tempDirs.push(dir);
  for (const level of ['info', 'warn', 'debug']) t.mock.method(console, level, () => {});
  const dbPath = path.join(dir, 'profiles.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA_1_0_0);
  const insert = db.prepare('INSERT INTO profiles VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  proxies.forEach((proxy, i) => insert.run(`id${i}`, `Perfil ${i}`, proxy, `id${i}`, '{"userAgent":"UA"}', '["loja"]', `nota ${i}`, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'));
  const rows = db.prepare('SELECT * FROM profiles').all();
  db.close();
  const backups = () => fs.readdirSync(dir).filter((f) => f.endsWith('.bak')).map((f) => path.join(dir, f));
  return { dir, dbPath, rows, backups };
}

test('banco da versão 1.0.0 migra sem perder nada, com cópia antes', async (t) => {
  const old = createOldDatabase(t);
  // A cópia some logo depois da migração; presa por outro programa, dá para conferir o que ela tem.
  const { rmSync } = fs;
  const locked = t.mock.method(fs, 'rmSync', (file, ...rest) => {
    if (file.endsWith('.bak')) throw Object.assign(new Error('em uso'), { code: 'EBUSY' });
    return rmSync(file, ...rest);
  });
  const db = openDatabase(old.dbPath);
  locked.mock.restore();
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);

  const store = new ProxyStore(db);
  const migrated = db.prepare('SELECT * FROM profiles').all()
    .map(({
      proxy_id: id, number, group_name: group, last_opened_at: opened, deleted_at: deleted, engine, engine_version: version, seed,
      hardware_identity: identity, identity_slot: slot, ...row
    }) => {
      assert.deepEqual([group, opened, deleted, identity, slot], ['', null, null, null, null]);
      assert.deepEqual([engine, version], ['playwright', null]);
      assert.equal(seed, seedFromProfileId(row.id));
      assert.equal(row.id, `id${number - 1}`); // numerados na ordem de criação
      return { ...row, proxy: id && store.getText(id) };
    });
  const expected = old.rows.map((row) => ({
    ...row,
    proxy: row.proxy && row.proxy.replace('Gate.Site.com', 'gate.site.com'),
    fingerprint_config: JSON.stringify(DEFAULT_FINGERPRINT), // o user-agent não existe mais
  }));
  assert.deepEqual(migrated, expected);
  assert.equal(store.list().length, 4); // o repetido virou um só; a mesma conta com outra senha, não
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  db.close();

  const [file, ...others] = old.backups();
  assert.equal(others.length, 0);
  const copy = new Database(file, { readonly: true });
  assert.deepEqual(copy.prepare('SELECT * FROM profiles').all(), old.rows);
  assert.equal(copy.pragma('integrity_check', { simple: true }), 'ok');
  copy.close();

  // Abrir de novo não migra nem copia outra vez, e apaga a cópia, que tem senhas em texto puro.
  openDatabase(old.dbPath).close();
  assert.deepEqual(old.backups(), []);

  // E o programa inteiro funciona com ele.
  const { api } = await startTestBackend(t, { dbPath: old.dbPath, profilesPath: path.join(old.dir, 'profiles') });
  assert.equal((await api('GET', '/profiles')).body.length, OLD_PROXIES.length);
  assert.equal((await api('GET', '/profiles/id2')).body.proxy, '1.2.3.4:80:maria:********');
});

test('proxy ilegível interrompe a migração sem mudar nada e sem mostrar o valor', (t) => {
  const old = createOldDatabase(t, ['1.2.3.4:80', 'quebrado:segredo']);
  assert.throws(() => openDatabase(old.dbPath), (error) => /Perfil 1/.test(error.message) && !/segredo/.test(error.message));
  const db = new Database(old.dbPath);
  assert.equal(db.pragma('user_version', { simple: true }), 0);
  assert.deepEqual(db.prepare('SELECT * FROM profiles').all(), old.rows);
  db.close();
});

test('banco novo não gera cópia; banco de versão futura é recusado', (t) => {
  const { dir } = createOldDatabase(t);
  const dbPath = path.join(dir, 'novo.db');
  const db = openDatabase(dbPath);
  db.pragma('user_version = 999');
  db.close();
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('novo.db.v')), []);
  assert.throws(() => openDatabase(dbPath), /versão mais nova/);
});

test('migração do Clearcote: só troca o nome do navegador antigo, inclusive na lixeira', () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE profiles (id TEXT, engine TEXT, deleted_at TEXT);
    INSERT INTO profiles VALUES ('a', 'fingerprint-chromium', NULL), ('b', 'playwright', NULL), ('c', 'fingerprint-chromium', '2026-12-29')`);
  toClearcote(db);
  assert.deepEqual(db.prepare('SELECT engine FROM profiles ORDER BY id').pluck().all(), ['clearcote', 'playwright', 'clearcote']);
  db.close();
});
