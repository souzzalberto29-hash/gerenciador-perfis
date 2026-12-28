import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { DEFAULT_FINGERPRINT, buildFingerprint, toContextOptions } from '../src/core/fingerprint.js';
import * as fingerprint from '../src/core/fingerprint.js';
import { up } from '../src/db/migrations/007-fingerprint-cleanup.js';
import { MIGRATIONS } from '../src/db/migrations/index.js';
import { startTestBackend } from './helpers.js';

const AUTO = { locale: null, timezoneId: null, viewport: null, colorScheme: null };
const REMOVED = {
  userAgent: 'UA/1', platform: 'MacIntel', vendor: 'V', webglVendor: 'W', webglRenderer: 'R',
  deviceScaleFactor: 2, isMobile: true, hasTouch: true,
};
/** O que a versão anterior gravava num perfil em que ninguém mexeu. */
const OLD_DEFAULT = {
  userAgent: null, viewport: { width: 1366, height: 768 }, locale: null, timezoneId: 'America/Sao_Paulo',
  platform: 'Win32', vendor: 'Google Inc.', webglVendor: 'Google Inc. (NVIDIA)', webglRenderer: 'ANGLE (NVIDIA)',
  deviceScaleFactor: 1, isMobile: false, hasTouch: false, colorScheme: 'light',
};

test('o disfarce por JavaScript não existe mais e o padrão é tudo automático', () => {
  assert.equal(fingerprint.getInitScript, undefined);
  assert.equal(fingerprint.generateRandomFingerprint, undefined);
  assert.deepEqual(DEFAULT_FINGERPRINT, AUTO);
  assert.deepEqual(buildFingerprint(), AUTO);
});

test('opções do Playwright: idioma e fuso null não são enviados', () => {
  assert.deepEqual(toContextOptions(AUTO), { viewport: null, colorScheme: null });
  const chosen = { locale: 'fr-FR', timezoneId: 'Asia/Tokyo', viewport: { width: 800, height: 600 }, colorScheme: 'dark' };
  assert.deepEqual(toContextOptions(buildFingerprint(chosen)), chosen);
});

test('valores válidos são aceitos, com maiúsculas corrigidas', () => {
  for (const [field, value, saved = value] of [
    ['locale', 'pt-BR'], ['locale', 'pt'], ['locale', 'pt-br', 'pt-BR'],
    ['timezoneId', 'UTC'], ['timezoneId', 'Asia/Kolkata'], ['timezoneId', 'asia/kolkata', 'Asia/Calcutta'],
    ['timezoneId', 'america/sao_paulo', 'America/Sao_Paulo'],
    ['colorScheme', 'light'], ['colorScheme', 'dark'], ['viewport', { width: 100, height: 10000 }],
  ]) assert.deepEqual(buildFingerprint({ [field]: value }), { ...AUTO, [field]: saved });
});

test('API: valor inválido, campo removido e campo desconhecido dão erro que diz o campo', async (t) => {
  const { api } = await startTestBackend(t);
  const { body: { id } } = await api('POST', '/profiles', { name: 'x', fingerprint_config: { locale: 'fr-FR' } });
  const cases = [
    ...['abc', 'pt_BR', '', 5, ['pt-BR']].map((v) => ['locale', v]),
    ...['Nada/Nada', '+03:00', '', 5].map((v) => ['timezoneId', v]),
    ...['roxo', 'Light', '', true].map((v) => ['colorScheme', v]),
    ...['800x600', { width: 800 }, { width: 99, height: 600 }, { width: 800.5, height: 600 }].map((v) => ['viewport', v]),
    ...Object.entries(REMOVED), ['canvas', 1], ['constructor', 1],
  ];
  for (const [field, value] of cases) {
    const label = `${field}=${JSON.stringify(value)}`;
    for (const [method, route] of [['POST', '/profiles'], ['PUT', `/profiles/${id}`]]) {
      const { status, body } = await api(method, route, { name: 'y', fingerprint_config: { [field]: value } });
      assert.equal(status, 400, label);
      assert.equal(body.error.code, 'VALIDATION_ERROR', label);
      assert.ok(body.error.message.includes(field), `${label}: ${body.error.message}`);
      if (Object.hasOwn(REMOVED, field)) assert.match(body.error.message, /não existe mais/);
    }
  }
  const { body: all } = await api('GET', '/profiles');
  assert.deepEqual(all.map((p) => [p.name, p.fingerprint_config]), [['x', { ...AUTO, locale: 'fr-FR' }]]);

  const { body: changed } = await api('PUT', `/profiles/${id}`, { fingerprint_config: { locale: null, colorScheme: 'dark' } });
  assert.deepEqual(changed.fingerprint_config, { ...AUTO, colorScheme: 'dark' });
});

test('importar JSON antigo ignora os campos removidos e mantém o resto', async (t) => {
  const { profileManager } = await startTestBackend(t);
  const kept = { locale: 'en-US', timezoneId: 'Asia/Tokyo', viewport: { width: 800, height: 600 }, colorScheme: 'dark' };
  const old = {
    id: 'velho', name: 'Loja', proxy: '1.2.3.4:80:u:p', userDataDir: 'C:/velho', tags: ['a'], group_name: 'G', notes: 'oi',
    fingerprint_config: { ...REMOVED, ...kept },
  };
  for (const data of [old, JSON.stringify(old)]) {
    const copy = await profileManager.importProfile(data);
    assert.deepEqual(copy.fingerprint_config, kept);
    for (const key of ['name', 'proxy', 'tags', 'group_name', 'notes']) assert.deepEqual(copy[key], old[key], key);
  }
  assert.deepEqual((await profileManager.importProfile({ name: 'x' })).fingerprint_config, AUTO);
  // Só os campos que já existiram são ignorados. O resto continua sendo erro.
  for (const bad of [{ canvas: 1 }, { timezoneId: 'Nada/Nada' }, 'texto', null]) {
    await assert.rejects(profileManager.importProfile({ name: 'x', fingerprint_config: bad }), { code: 'VALIDATION_ERROR' });
  }
});

test('migração 007: limpa o fingerprint e não mexe em mais nada', () => {
  assert.ok(MIGRATIONS.includes(up));
  const size = { width: 800, height: 600 };
  const cases = [
    ['padrão antigo', OLD_DEFAULT, AUTO],
    ['só campos removidos mudaram', { ...OLD_DEFAULT, ...REMOVED }, AUTO],
    ['tudo escolhido', { ...OLD_DEFAULT, locale: 'fr-FR', timezoneId: 'Asia/Tokyo', viewport: size, colorScheme: 'dark' },
      { locale: 'fr-FR', timezoneId: 'Asia/Tokyo', viewport: size, colorScheme: 'dark' }],
    ['só a tela escolhida', { ...OLD_DEFAULT, viewport: size }, { ...AUTO, viewport: size }],
    ['tela já automática', { ...OLD_DEFAULT, viewport: null }, AUTO],
    ['tudo inválido', { ...OLD_DEFAULT, locale: 'abc', timezoneId: 'Nada/Nada', viewport: { width: 1 }, colorScheme: 'roxo' }, AUTO],
    ['um inválido não derruba os outros', { ...OLD_DEFAULT, locale: 'fr-FR', timezoneId: 'Nada/Nada' }, { ...AUTO, locale: 'fr-FR' }],
    ['versão básica, sem os campos', { userAgent: 'UA', viewport: size }, { ...AUTO, viewport: size }],
    ['vazio', {}, AUTO],
    ['não é objeto', null, AUTO],
    ['lista', [1], AUTO],
  ];

  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys = ON');
    for (const before of MIGRATIONS.slice(0, MIGRATIONS.indexOf(up))) before(db);
    db.prepare(`INSERT INTO proxies (id, type, host, port, username, password, created_at, updated_at)
      VALUES ('px', 'http', '1.2.3.4', 80, 'u', 'segredo', 'c', 'u')`).run();
    const insert = db.prepare(`INSERT INTO profiles
      (id, number, name, proxy_id, userDataDir, fingerprint_config, tags, group_name, notes, created_at, updated_at, last_opened_at, deleted_at)
      VALUES (?, ?, ?, 'px', ?, ?, '["loja"]', 'Clientes', 'nota', 'criado', 'alterado', 'aberto', ?)`);
    // Metade fica na lixeira: ela também precisa ser limpa e continuar lá.
    cases.forEach(([name, old], i) => insert.run(`id${i}`, i + 1, name, `pasta${i}`, JSON.stringify(old), i % 2 ? '2026-12-01' : null));
    const read = () => db.prepare('SELECT * FROM profiles ORDER BY number').all();
    const others = (rows) => rows.map(({ fingerprint_config: _, ...row }) => row);
    const before = read();
    const proxies = db.prepare('SELECT * FROM proxies').all();

    up(db);

    const after = read();
    cases.forEach(([name, , expected], i) => assert.deepEqual(JSON.parse(after[i].fingerprint_config), expected, name));
    assert.deepEqual(others(after), others(before));
    assert.deepEqual(db.prepare('SELECT * FROM proxies').all(), proxies);
  } finally {
    db.close();
  }
});
