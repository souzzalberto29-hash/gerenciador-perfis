import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { up } from '../src/db/migrations/006-proxy-country.js';
import { MIGRATIONS } from '../src/db/migrations/index.js';

test('migração 006: guarda o país conhecido e mantém pendente a mudança já detectada', () => {
  const db = new Database(':memory:');
  for (const migrate of MIGRATIONS.slice(0, MIGRATIONS.indexOf(up))) migrate(db);
  const insert = db.prepare("INSERT INTO proxies (id, type, host, port, previous_country, last_country, created_at, updated_at) VALUES (?, 'http', 'a', 1, ?, ?, '', '')");
  insert.run('mudou', 'DE', 'FR');
  insert.run('igual', 'DE', 'DE');
  insert.run('um-teste', null, 'DE');
  insert.run('nunca', null, null);
  up(db);
  const accepted = Object.fromEntries(db.prepare('SELECT id, accepted_country FROM proxies').raw().all());
  assert.deepEqual(accepted, { mudou: 'DE', igual: 'DE', 'um-teste': 'DE', nunca: null });
  db.close();
});
