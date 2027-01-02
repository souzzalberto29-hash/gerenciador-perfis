import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { chromium } from 'playwright';
import { BrowserLauncher } from '../src/core/BrowserLauncher.js';
import { openDatabase } from '../src/db/database.js';
import { MIGRATIONS } from '../src/db/migrations/index.js';
import { listOldCopies } from '../src/db/oldCopies.js';
import { ProxyStore } from '../src/proxy/ProxyStore.js';
import { checkSecrets } from '../src/proxy/secrets.js';
import { logger } from '../src/utils/logger.js';
import { startTestBackend } from './helpers.js';

const windowsOnly = process.platform !== 'win32';
const PASSWORD = 'senha-muito-secreta';
const LINK = 'https://fornecedor.teste/girar?k=token-muito-secreto';
const SECRETS = [PASSWORD, 'token-muito-secreto', 'senha-apagada'];

const tempDirs = [];
after(() => tempDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perfis-segredos-'));
  tempDirs.push(dir);
  for (const level of ['debug', 'info', 'warn', 'error']) t.mock.method(console, level, () => {});
  logger.setFile(path.join(dir, 'app.log'));
  const dbPath = path.join(dir, 'profiles.db');
  const keyPath = path.join(dir, 'proxies.key');
  const open = () => {
    const db = openDatabase(dbPath);
    const store = new ProxyStore(db);
    return { db, store, texts: () => store.list().map(({ id }) => store.getText(id)).sort(), close: () => db.close() };
  };
  /** Arquivos do banco (sem as cópias .bak) que contêm algum segredo em texto puro. */
  const leaks = () => fs.readdirSync(dir).filter((name) => !name.endsWith('.bak') && fs.statSync(path.join(dir, name)).isFile())
    .filter((name) => SECRETS.some((secret) => fs.readFileSync(path.join(dir, name)).includes(secret)));
  const copies = () => fs.readdirSync(dir).filter((name) => name.endsWith('.bak')).sort();
  return { dir, dbPath, keyPath, open, leaks, copies, log: () => fs.readFileSync(path.join(dir, 'app.log'), 'utf8') };
}

/**
 * Banco da versão 8 como ficaria depois de uma queda: com -wal cheio e restos de linhas apagadas.
 * Usa as migrações antigas de verdade.
 */
function createVersion8(env) {
  const live = path.join(env.dir, 'antes');
  fs.mkdirSync(live);
  const db = new Database(path.join(live, 'profiles.db'));
  db.pragma('journal_mode = WAL');
  for (const up of MIGRATIONS.slice(0, 8)) up(db);
  db.pragma('user_version = 8');
  const insert = db.prepare(`INSERT INTO proxies (id, type, host, port, username, password, rotation_url, created_at, updated_at)
    VALUES (?, 'http', 'gate.teste', ?, ?, ?, ?, '2026-01-01', '2026-01-01')`);
  insert.run('a', 1, 'maria', PASSWORD, LINK);
  insert.run('b', 2, 'maria', 'v1:parece-criptografada', null);
  insert.run('c', 3, 'maria', 'v0:parece-pendente', null);
  insert.run('d', 4, null, null, null);
  for (let i = 0; i < 300; i += 1) insert.run(`x${i}`, 5, `u${i}`, `senha-apagada-${i}`, null);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.exec("DELETE FROM proxies WHERE id GLOB 'x*'; UPDATE proxies SET name = 'mudou'");
  for (const suffix of ['', '-wal']) fs.copyFileSync(path.join(live, `profiles.db${suffix}`), env.dbPath + suffix);
  db.close();
  fs.rmSync(live, { recursive: true });
}
const VERSION_8_TEXTS = ['gate.teste:1:maria:senha-muito-secreta', 'gate.teste:2:maria:v1:parece-criptografada',
  'gate.teste:3:maria:v0:parece-pendente', 'gate.teste:4'];

test('ida e volta: grava criptografado, lê igual ao reabrir, e cada gravação é diferente', (t) => {
  const env = setup(t);
  const first = env.open();
  assert.equal(fs.existsSync(env.keyPath), false); // sem segredo, sem chave e sem demora
  const values = [PASSWORD, 'ção 🔑 \'"', 'v1:x', 'x'.repeat(1000)];
  const ids = values.map((password, i) => first.store.create({ host: 'a.teste', port: i + 1, username: 'u', password, rotation_url: LINK }).id);
  const raw = () => first.db.prepare('SELECT password, rotation_url FROM proxies').raw().all().flat();
  assert.ok(raw().every((value) => /^v1:[A-Za-z0-9+/=]+$/.test(value)));
  assert.equal(new Set(raw()).size, 8); // o mesmo link quatro vezes, sempre diferente
  assert.deepEqual(env.leaks(), []); // com o banco aberto: profiles.db, -wal, -shm, chave e log
  first.close();

  const again = env.open();
  ids.forEach((id, i) => {
    assert.equal(again.store.getConnection(id).password, values[i]);
    assert.equal(again.store.getRotationUrl(id), LINK);
  });
  assert.deepEqual(checkSecrets(again.db), { readable: true, total: 8, unreadable: 0, unprotected: 0 });
  // Duplicado, edição sem redigitar e troca de endereço.
  assert.throws(() => again.store.create({ host: 'a.teste', port: 1, username: 'u', password: PASSWORD }), { code: 'PROXY_DUPLICATE' });
  again.store.update(ids[0], { name: 'Casa', port: 99 });
  assert.equal(again.store.getText(ids[0]), `a.teste:99:u:${PASSWORD}`);
  again.close();
  assert.deepEqual(env.leaks(), []);
});

test('valor alterado, trocado entre proxies ou entre campos é recusado', (t) => {
  const env = setup(t);
  const { db, store, close } = env.open();
  const [a, b] = [1, 2].map((port) => store.create({ host: 'a.teste', port, username: 'u', password: `p${port}`, rotation_url: LINK }).id);
  const get = (id) => db.prepare('SELECT password, rotation_url FROM proxies WHERE id = ?').get(id);
  const set = (id, value) => db.prepare('UPDATE proxies SET password = ? WHERE id = ?').run(value, id);
  const good = get(a).password;
  const bytes = Buffer.from(good.slice(3), 'base64');
  const flipped = (i) => { const copy = Buffer.from(bytes); copy[i] ^= 1; return `v1:${copy.toString('base64')}`; };
  const bad = [get(b).password, get(a).rotation_url, flipped(0), flipped(12), flipped(bytes.length - 1), good.slice(0, 20), 'v1:', 'p1', 'v2:x', ''];
  for (const value of bad) {
    set(a, value);
    assert.throws(() => store.getText(a), { code: 'PROXY_SECRET_UNREADABLE' }, value);
    assert.equal(store.getRotationUrl(a), LINK); // um segredo ruim não estraga o outro
    assert.deepEqual(store.get(a).alerts.map((alert) => alert.type), ['PASSWORD_UNREADABLE']);
  }
  assert.equal(checkSecrets(db).unreadable, 1);
  set(a, good);
  assert.equal(store.getText(a), 'a.teste:1:u:p1');
  close();
});

test('banco versão 8: protege tudo uma vez só e não deixa sobras em nenhum arquivo', (t) => {
  const env = setup(t);
  createVersion8(env);
  assert.deepEqual(env.leaks().sort(), ['profiles.db', 'profiles.db-wal']); // a busca acha quando existe
  const { db, texts, store, close } = env.open();
  assert.deepEqual(texts(), VERSION_8_TEXTS);
  assert.equal(store.getRotationUrl('a'), LINK);
  assert.deepEqual(checkSecrets(db), { readable: true, total: 4, unreadable: 0, unprotected: 0 });
  assert.equal(db.prepare('SELECT COUNT(*) FROM secrets_cleanup').pluck().get(), 0);
  assert.deepEqual(env.leaks(), []);
  const stored = db.prepare('SELECT password FROM proxies').all();
  close();
  assert.deepEqual(env.leaks(), []);

  const again = env.open();
  assert.deepEqual(again.db.prepare('SELECT password FROM proxies').all(), stored); // não criptografa de novo
  assert.deepEqual(again.texts(), VERSION_8_TEXTS);
  again.close();
  // A cópia feita antes da própria 009 tinha as senhas: some sozinha, e o log diz qual foi.
  assert.deepEqual(env.copies(), []);
  assert.equal(env.log().match(/Cópia antiga do banco apagada.*profiles\.db\.v8-/g).length, 1);
});

test('cópias antigas: some só o que tem senha em texto puro, e só com tudo confirmado', async (t) => {
  const old = ['profiles.db.v0-2026.bak', 'profiles.db.v8-2026.bak'];
  const legit = ['outro.db.v1-x.bak', 'profiles.db.bak', 'profiles.db.v10-2026.bak', 'profiles.db.v9-2026.bak'];
  const start = (sub) => {
    const env = setup(sub);
    for (const name of [...old, ...legit]) fs.writeFileSync(path.join(env.dir, name), 'x');
    return env;
  };
  const withProxy = (env) => {
    const opened = env.open();
    opened.store.create({ proxy: `1.2.3.4:80:maria:${PASSWORD}` });
    return opened;
  };

  await t.test('banco vazio mantém; com dados e tudo certo, apaga', (sub) => {
    const env = start(sub);
    withProxy(env).close(); // abriu vazio: a cópia podia ser tudo o que restou
    assert.deepEqual(env.copies(), [...old, ...legit].sort());
    assert.match(env.log(), /foram mantidas.*vazio/);
    env.open().close();
    assert.deepEqual(env.copies(), legit);
    for (const name of old) assert.ok(env.log().includes(name));
    assert.ok(!env.log().includes(PASSWORD));
  });

  await t.test('senha ilegível mantém', (sub) => {
    const env = start(sub);
    withProxy(env).close();
    fs.renameSync(env.keyPath, `${env.keyPath}.guardada`);
    env.open().close();
    assert.deepEqual(env.copies(), [...old, ...legit].sort());
    fs.renameSync(`${env.keyPath}.guardada`, env.keyPath);
    env.open().close();
    assert.deepEqual(env.copies(), legit);
  });

  await t.test('banco com defeito mantém', (sub) => {
    const env = start(sub);
    withProxy(env).close();
    const { pragma } = Database.prototype;
    const mock = sub.mock.method(Database.prototype, 'pragma', function run(sql, ...rest) {
      return sql === 'integrity_check' ? 'defeito' : pragma.call(this, sql, ...rest);
    });
    env.open().close();
    mock.mock.restore();
    assert.deepEqual(env.copies(), [...old, ...legit].sort());
  });

  await t.test('arquivo que não apaga não impede de abrir nem segura os outros', (sub) => {
    const env = start(sub);
    withProxy(env).close();
    const { rmSync } = fs;
    const mock = sub.mock.method(fs, 'rmSync', (file, ...rest) => {
      if (String(file).endsWith(old[0])) throw Object.assign(new Error('em uso'), { code: 'EBUSY' });
      return rmSync(file, ...rest);
    });
    env.open().close();
    mock.mock.restore();
    assert.deepEqual(env.copies(), [old[0], ...legit].sort());
    assert.match(env.log(), /Não foi possível apagar.*EBUSY/);
    env.open().close();
    assert.deepEqual(env.copies(), legit);
  });
});

test('banco 1.0.0: passa pela 002 e pela 009', (t) => {
  const env = setup(t);
  const old = new Database(env.dbPath);
  old.exec(fs.readFileSync(new URL('../src/db/migrations/001-profiles.sql', import.meta.url), 'utf8')); // igual ao da 1.0.0
  const insert = old.prepare("INSERT INTO profiles VALUES (?, ?, ?, ?, '{}', '[]', '', '2026-01-01', '2026-01-01')");
  insert.run('1', 'A', `1.2.3.4:80:maria:${PASSWORD}`, '1');
  insert.run('2', 'B', '1.2.3.4:81:maria:v1:x', '2');
  old.close();
  assert.deepEqual(env.leaks(), ['profiles.db']);
  const { texts, close } = env.open();
  assert.deepEqual(texts(), [`1.2.3.4:80:maria:${PASSWORD}`, '1.2.3.4:81:maria:v1:x']);
  assert.deepEqual(env.leaks(), []);
  close();
  assert.deepEqual(env.leaks(), []);
});

test('queda antes da limpeza: a próxima abertura termina', (t) => {
  const env = setup(t);
  createVersion8(env);
  const { exec: original } = Database.prototype;
  const exec = t.mock.method(Database.prototype, 'exec', function run(sql) {
    if (sql === 'VACUUM') throw new Error('caiu');
    return original.call(this, sql);
  });
  env.open().close();
  exec.mock.restore();
  assert.equal(env.copies().length, 1); // sem terminar a limpeza, a cópia fica
  const { db, texts, close } = env.open();
  assert.equal(db.prepare('SELECT COUNT(*) FROM secrets_cleanup').pluck().get(), 0);
  assert.deepEqual(texts(), VERSION_8_TEXTS);
  close();
  assert.deepEqual([env.leaks(), env.copies()], [[], []]);
});

for (const [name, damage] of Object.entries({
  perdida: (file) => fs.renameSync(file, `${file}.guardada`),
  cortada: (file) => fs.truncateSync(file, 20),
  'de outro usuário': (file) => {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const data = Buffer.from(saved.key, 'base64');
    data[30] ^= 1; // o identificador da chave do Windows que protege esta
    fs.writeFileSync(file, JSON.stringify({ ...saved, key: data.toString('base64') }));
  },
})) {
  test(`chave ${name}: o programa abre, o perfil não, e basta digitar a senha de novo`, { skip: windowsOnly && name === 'de outro usuário' }, async (t) => {
    const env = setup(t);
    const before = env.open();
    before.store.create({ proxy: `1.2.3.4:80:maria:${PASSWORD}`, rotation_url: LINK });
    before.store.create({ host: 'x.teste', port: 1, username: 'u', password: 'outra', name: 'Outro' });
    before.close();
    damage(env.keyPath);
    const damaged = fs.existsSync(env.keyPath) ? fs.readFileSync(env.keyPath, 'utf8') : null;

    const launched = t.mock.method(chromium, 'launchPersistentContext', async () => { throw new Error('não era para abrir'); });
    const { api, profileManager, proxyStore } = await startTestBackend(t, { dbPath: env.dbPath, profilesPath: path.join(env.dir, 'profiles') });
    const proxy = proxyStore.list().find((p) => p.host === '1.2.3.4');
    const manual = { timezoneId: 'Asia/Tokyo', locale: 'ja-JP' }; // sem isto, o teste do proxy já barraria
    const profile = await profileManager.createProfile('Loja', null, { proxy_id: proxy.id, fingerprint_config: manual });
    fs.writeFileSync(path.join(profile.userDataDir, 'cookies'), 'login');
    const listed = (await api('GET', '/profiles')).body;
    assert.deepEqual(listed.map((p) => [p.proxy, p.proxy_unreadable]), [['1.2.3.4:80:maria:********', true]]);

    for (const body of [undefined, { force: true }]) {
      const { status, body: { error } } = await api('POST', `/profiles/${profile.id}/open`, body);
      assert.deepEqual([status, error.code], [409, 'PROXY_SECRET_UNREADABLE']);
      assert.match(error.message, /digite a senha de novo/);
    }
    // Mesmo sem passar pela API, com o perfil direto no launcher.
    await assert.rejects(new BrowserLauncher().open(profileManager.getProfileById(profile.id)), { code: 'PROXY_SECRET_UNREADABLE' });
    await assert.rejects(new BrowserLauncher().open({ ...profile, proxy: null, proxy_unreadable: false }), { code: 'PROXY_SECRET_UNREADABLE' });
    assert.equal(launched.mock.callCount(), 0);
    assert.equal((await api('POST', `/proxies/${proxy.id}/test`)).body.error.code, 'PROXY_SECRET_UNREADABLE');
    assert.equal((await api('POST', `/proxies/${proxy.id}/rotate`)).body.error.code, 'PROXY_SECRET_UNREADABLE');

    // A exportação não finge que não há proxy, e importar isso é recusado.
    const exported = profileManager.exportProfile(profile.id);
    assert.match(exported.warnings.join(), /não está neste arquivo/);
    await assert.rejects(profileManager.importProfile(exported), { code: 'VALIDATION_ERROR' });

    // Só ler não cria nem troca chave.
    assert.equal(fs.existsSync(env.keyPath) ? fs.readFileSync(env.keyPath, 'utf8') : null, damaged);

    // Editar sem a senha explica; com a senha, resolve só aquele proxy.
    assert.equal((await api('PUT', `/proxies/${proxy.id}`, { name: 'x' })).body.error.code, 'PROXY_SECRET_UNREADABLE');
    const fixed = await api('PUT', `/proxies/${proxy.id}`, { password: 'nova-senha' });
    assert.deepEqual(fixed.body.alerts.map((alert) => alert.type), ['ROTATION_URL_UNREADABLE']);
    assert.equal(profileManager.getProfileById(profile.id).proxy, '1.2.3.4:80:maria:nova-senha');
    assert.equal(fs.readFileSync(path.join(profile.userDataDir, 'cookies'), 'utf8'), 'login');
    assert.equal(proxyStore.list().find((p) => p.name === 'Outro').alerts[0].type, 'PASSWORD_UNREADABLE');
    // A chave que não abre continua guardada, byte a byte.
    if (damaged !== null) {
      const aside = fs.readdirSync(env.dir).filter((file) => file.startsWith('proxies.key.ilegivel-'));
      assert.deepEqual(aside.map((file) => fs.readFileSync(path.join(env.dir, file), 'utf8')), [damaged]);
    }
  });
}

test('Windows sem responder: nada muda, a migração espera, e senha nova não é gravada em texto puro', { skip: windowsOnly }, (t) => {
  const env = setup(t);
  createVersion8(env);
  const root = process.env.SystemRoot;
  t.after(() => { process.env.SystemRoot = root; });
  process.env.SystemRoot = 'C:\\nao-existe';
  const offline = env.open();
  assert.deepEqual(offline.texts(), VERSION_8_TEXTS); // os proxies continuam funcionando
  assert.deepEqual(checkSecrets(offline.db), { readable: true, total: 4, unreadable: 0, unprotected: 4 });
  assert.throws(() => offline.store.create({ proxy: '9.9.9.9:1:u:nova' }), { code: 'SECRET_KEY_UNAVAILABLE' });
  assert.equal(offline.store.list().length, 4);
  offline.close();
  assert.match(env.log(), /ainda sem proteção/);
  assert.equal(env.copies().length, 1);

  process.env.SystemRoot = root;
  const online = env.open();
  assert.deepEqual([online.texts(), checkSecrets(online.db).unprotected], [VERSION_8_TEXTS, 0]);
  online.close();
  assert.deepEqual([env.leaks(), env.copies()], [[], []]);
  const key = fs.readFileSync(env.keyPath, 'utf8');

  // Com a chave já criada, a falha é passageira: não pede a senha de novo nem troca a chave.
  process.env.SystemRoot = 'C:\\nao-existe';
  const later = env.open();
  assert.throws(() => later.store.getText('a'), /Feche o programa e abra de novo/);
  assert.throws(() => later.store.update('a', { password: 'x' }), { code: 'SECRET_KEY_UNAVAILABLE' });
  later.close();
  assert.equal(fs.readFileSync(env.keyPath, 'utf8'), key);
  process.env.SystemRoot = root;
  const back = env.open();
  assert.deepEqual(back.texts(), VERSION_8_TEXTS);
  back.close();
});

test('programas abrindo juntos: uma chave só, e todos leem tudo', async (t) => {
  const env = setup(t);
  createVersion8(env);
  const child = fileURLToPath(new URL('./openDatabaseChild.js', import.meta.url));
  const startAt = String(Date.now() + 1500);
  const results = await Promise.all(Array.from({ length: 3 }, () => promisify(execFile)(process.execPath, [child, env.dbPath, startAt])));
  const { db, texts, close } = env.open();
  const all = texts();
  assert.equal(all.length, VERSION_8_TEXTS.length + 3);
  for (const { stdout } of results) {
    const seen = JSON.parse(stdout);
    for (const text of VERSION_8_TEXTS) assert.ok(seen.texts.includes(text));
    assert.ok(all.some((text) => text.endsWith(`senha-${seen.pid}`)));
  }
  assert.equal(checkSecrets(db).readable, true);
  assert.deepEqual(fs.readdirSync(env.dir).filter((name) => name.startsWith('proxies.key')), ['proxies.key']);
  assert.deepEqual(env.copies(), []);
  close();
  assert.deepEqual(env.leaks(), []);
});

test('API: nenhuma resposta traz a senha, e as cópias antigas só somem quando pedido pelo nome', async (t) => {
  const env = setup(t);
  createVersion8(env);
  const { api } = await startTestBackend(t, { dbPath: env.dbPath, profilesPath: path.join(env.dir, 'profiles'), logPath: path.join(env.dir, 'app.log') });
  // Com o programa já aberto: na abertura, as duas primeiras seriam apagadas sozinhas.
  for (const name of ['profiles.db.v0-2026.bak', 'profiles.db.v8-2026.bak', 'profiles.db.v9-2026.bak', 'profiles.db.v10-2026.bak', 'profiles.db.bak', 'outro.db.v1-x.bak']) {
    fs.writeFileSync(path.join(env.dir, name), 'x');
  }
  const seen = [];
  const call = async (...args) => { const res = await api(...args); seen.push(res.body); return res; };
  const { body: profile } = await call('POST', '/profiles', { name: 'A', proxy_id: 'a' });
  await call('PUT', `/profiles/${profile.id}`, { notes: 'x' });
  await call('GET', `/profiles/${profile.id}`);
  await call('GET', '/profiles');
  await call('DELETE', `/profiles/${profile.id}`);
  await call('GET', '/trash');
  await call('POST', `/trash/${profile.id}/restore`);
  await call('GET', '/proxies');

  const { body: status } = await call('GET', '/secrets');
  assert.equal(status.unprotected, 0);
  const names = status.old_copies.map((copy) => copy.name);
  assert.deepEqual(names.sort(), ['profiles.db.v0-2026.bak', 'profiles.db.v8-2026.bak']);
  for (const bad of [undefined, {}, { names: [] }, { names: 'x' }, { names: [5] }]) {
    assert.equal((await api('POST', '/secrets/delete-old-copies', bad)).status, 400);
  }
  const outside = ['profiles.db', '../x', 'profiles.db.v9-2026.bak', 'proxies.key'];
  assert.equal((await call('POST', '/secrets/delete-old-copies', { names: outside })).body.deleted, 0);
  const done = (await call('POST', '/secrets/delete-old-copies', { names: ['profiles.db.v0-2026.bak'] })).body;
  assert.deepEqual([done.deleted, done.old_copies.length], [1, 1]);
  assert.deepEqual(fs.readdirSync(env.dir).filter((name) => name.endsWith('.bak')).length, 5);
  assert.ok(fs.existsSync(env.dbPath) && fs.existsSync(env.keyPath));
  const everything = JSON.stringify(seen) + env.log();
  for (const secret of SECRETS) assert.ok(!everything.includes(secret), secret);
});

test('tela: avisa senha ilegível, aceita a nova e apaga as cópias antigas', async (t) => {
  const env = setup(t);
  createVersion8(env);
  env.open().close();
  fs.renameSync(env.keyPath, `${env.keyPath}.guardada`);
  fs.writeFileSync(path.join(env.dir, 'profiles.db.v8-2026.bak'), 'x'); // com senha ilegível, não some sozinha
  const { url, proxyStore } = await startTestBackend(t, { dbPath: env.dbPath, profilesPath: path.join(env.dir, 'profiles') });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  const dialogs = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); dialog.accept(); });
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
  await page.goto(url);
  await page.getByRole('button', { name: 'Proxies', exact: true }).click();
  const row = page.locator('#proxy-rows tr').filter({ hasText: 'gate.teste:1' });
  await row.getByText('A senha deste proxy não pode ser lida').waitFor();
  await page.getByText('1 cópia(s) antiga(s) do banco').waitFor();
  await shot('segredos-aviso');

  await row.getByRole('button', { name: 'Mais opções' }).click();
  await page.locator('#proxy-menu').getByRole('button', { name: 'Editar' }).click();
  assert.equal(await page.getByLabel('Senha').getAttribute('placeholder'), 'Ilegível. Digite de novo.');
  await page.getByLabel('Senha').fill('nova');
  await page.locator('#proxy-form').getByRole('button', { name: 'Salvar' }).click();
  await row.getByText('A senha deste proxy não pode ser lida').waitFor({ state: 'detached' });
  assert.equal(proxyStore.getText('a'), 'gate.teste:1:maria:nova');

  await page.getByRole('button', { name: 'Apagar cópias antigas' }).click();
  await page.locator('#old-copies').waitFor({ state: 'hidden' });
  assert.match(dialogs[0], /ATENÇÃO: há proxies com a senha ilegível/); // os outros dois continuam sem
  assert.deepEqual(listOldCopies(env.dbPath), []);
  assert.deepEqual(problems, []);
});
