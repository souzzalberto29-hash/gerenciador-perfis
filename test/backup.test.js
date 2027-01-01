import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { isLeftOut } from '../src/backup/caches.js';
import { sha256 } from '../src/backup/manifest.js';
import { isSafeRelative, resolveInside } from '../src/backup/safePath.js';
import { put, setup } from './backupHelpers.js';
import { startTestBackend } from './helpers.js';

const PROXY = '1.2.3.4:8080:maria:segredo123';

const read = (...parts) => fs.readFile(path.join(...parts), 'utf8');
const exists = (...parts) => fs.access(path.join(...parts)).then(() => true, () => false);
const folders = (dest, kind) => fs.readdir(path.join(dest, kind));

/** Muda um manifesto e acerta os hashes, como faria quem quer enganar o programa. */
async function forgeCopy(dest, change) {
  const [backup] = await folders(dest, 'backups');
  const [copy] = await folders(dest, 'perfis');
  const file = path.join(dest, 'perfis', copy, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  change(manifest);
  await fs.writeFile(file, JSON.stringify(manifest));
  const main = path.join(dest, 'backups', backup, 'manifest.json');
  const outer = JSON.parse(await fs.readFile(main, 'utf8'));
  outer.profiles[0].copy_sha256 = sha256(JSON.stringify(manifest));
  await fs.writeFile(main, JSON.stringify(outer));
}

test('perfil apagado de vez volta com login, proxy, número e grupo', async (t) => {
  const { add, run, restore, profileManager, proxyStore } = await setup(t);
  const a = await add('Loja', {}, PROXY);
  await add('Outra');
  profileManager.updateProfile(a.id, { group_name: 'Clientes', tags: ['vip'] });
  const backup = await run();
  assert.equal(backup.profiles, 2);
  assert.deepEqual(backup.left_out, []);

  profileManager.trashProfile(a.id);
  await profileManager.deleteProfile(a.id);
  proxyStore.delete(proxyStore.list()[0].id);
  await profileManager.createProfile('Nova'); // não pode perder o número dela

  const result = await restore(backup.id, { profileId: a.id });
  assert.deepEqual(result.restored, [{ id: a.id, name: 'Loja' }]);
  assert.deepEqual(result.needs_password, []);
  const back = profileManager.getProfileById(a.id);
  assert.equal(back.proxy, PROXY);
  assert.deepEqual([back.group_name, back.tags, back.number, back.seed], ['Clientes', ['vip'], a.number, a.seed]);
  assert.equal(await read(back.userDataDir, 'Default/Network/Cookies'), 'login de Loja');
});

test('número já usado por outro perfil: o restaurado recebe um livre', async (t) => {
  const { add, run, restore, profileManager } = await setup(t);
  const a = await add('A');
  const backup = await run();
  profileManager.trashProfile(a.id);
  await profileManager.deleteProfile(a.id);
  const b = await add('B');
  assert.equal(b.number, a.number);
  await restore(backup.id, { profileId: a.id });
  assert.equal(profileManager.getProfileById(a.id).number, 2);
});

test('caches ficam de fora; login, armazenamento e extensões entram', async (t) => {
  const { add, run, dest } = await setup(t);
  const kept = ['Default/Network/Cookies', 'Default/IndexedDB/https_x/1.log', 'Default/Local Storage/leveldb/1.ldb', 'Local State',
    'Default/Extensions/abc/1.0/Cache/code.js', 'Default/Extensions/abc/1.0/manifest.json', 'Default/Local Extension Settings/abc/1.log',
    'Default/Service Worker/Database/1.log', 'Default/Service Worker/ScriptCache/1', 'Default/Secure Preferences', 'Default/Login Data', 'Last Version',
    'Default/Session Storage/1.log', 'Default/WebStorage/QuotaManager', 'Default/Sessions/Tabs_1'];
  const left = ['Default/Cache/Cache_Data/f_1', 'Default/Code Cache/js/1', 'Default/GPUCache/data_0', 'Default/Service Worker/CacheStorage/x/1',
    'Default/DawnWebGPUCache/1', 'ShaderCache/1', 'GrShaderCache/1', 'BrowserMetrics/1.pma', 'Crashpad/reports/1', 'lockfile', 'Profile 1/Cache/1'];
  await add('A', Object.fromEntries([...kept, ...left].map((name) => [name, name])));
  await run();
  const [copy] = await folders(dest, 'perfis');
  const root = path.join(dest, 'perfis', copy, 'arquivos');
  for (const name of kept) assert.ok(await exists(root, name), `faltou ${name}`);
  for (const name of left) assert.ok(!await exists(root, name), `sobrou ${name}`);
  assert.equal(isLeftOut('Default/Extensions/Cache'), false);
});

test('só copia o que mudou, e arquivo igual não ocupa espaço de novo', async (t) => {
  const { add, run, dest } = await setup(t);
  const big = 'x'.repeat(300000);
  const a = await add('A', { 'Default/IndexedDB/grande': big });
  await add('B');
  await run();
  const first = await folders(dest, 'perfis');
  assert.equal(first.length, 2);
  await sleep(20);
  const same = await run();
  assert.deepEqual(await folders(dest, 'perfis'), first); // nada mudou: nenhuma cópia nova
  await put(a.userDataDir, { 'Default/Network/Cookies': 'login novo' });
  const changed = await run();
  assert.equal((await folders(dest, 'perfis')).length, 3);
  assert.ok(changed.written_bytes - same.written_bytes < 1000, 'o arquivo grande foi copiado de novo');
  const links = await Promise.all((await folders(dest, 'perfis')).filter((n) => n.startsWith(a.id))
    .map((n) => fs.stat(path.join(dest, 'perfis', n, 'arquivos/Default/IndexedDB/grande'))));
  assert.deepEqual(links.map((s) => s.nlink), [2, 2]);
});

test('disco que não aceita hardlink (exFAT): copia de novo e funciona', async (t) => {
  const { add, run, restore, dest } = await setup(t);
  const a = await add('A');
  await run();
  t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('sem link'), { code: 'EISDIR' }); });
  await put(a.userDataDir, { novo: '1' });
  const backup = await run();
  assert.equal((await folders(dest, 'perfis')).length, 2);
  assert.equal((await restore(backup.id, { profileId: a.id, overwrite: true })).restored.length, 1);
});

test('perfil aberto fica de fora, vale a cópia anterior, e entra na rodada seguinte', async (t) => {
  const { add, run, service, browserLauncher } = await setup(t);
  const a = await add('A');
  const b = await add('B');
  await run();
  await put(a.userDataDir, { 'Default/Network/Cookies': 'mudou' });
  const open = new Set([a.id]);
  const lookup = t.mock.method(browserLauncher, 'isOpen', (id) => open.has(id));
  const partial = await run();
  assert.deepEqual(partial.left_out.map((p) => [p.name, p.reason]), [['A', 'estava aberto']]);
  assert.ok(partial.left_out[0].copied_at);
  assert.equal((await service.get(partial.id)).profiles.length, 2);
  await assert.rejects(service.startRestore(partial.id, { profileId: a.id, overwrite: true }), /Feche o perfil/);
  open.clear();
  assert.deepEqual((await run()).left_out, []);
  lookup.mock.restore();
  assert.ok(b);
});

test('abrir tem prioridade: cancela a cópia do perfil, e o resto do backup continua', async (t) => {
  let hold;
  const { service, add, browserLauncher, dest } = await setup(t);
  const a = await add('A', { 'Default/IndexedDB/grande': Buffer.alloc(60 * 1024 * 1024, 1) });
  await add('B');
  const started = new Promise((resolve) => { hold = resolve; });
  const realOpen = fs.open;
  t.mock.method(fs, 'open', async (file, ...rest) => {
    if (String(file).includes('temporario') && String(file).endsWith('grande')) hold();
    return realOpen.call(fs, file, ...rest);
  });
  await service.start();
  await started;
  const before = performance.now();
  await browserLauncher.open(a);
  assert.equal(browserLauncher.getStatus(a.id), 'open');
  t.diagnostic(`abriu em ${Math.round(performance.now() - before)} ms com a cópia em andamento`);
  await service.idle();
  const [backup] = await service.list();
  assert.deepEqual(backup.left_out.map((p) => [p.name, p.copied_at]), [['A', null]]);
  assert.equal((await folders(dest, 'perfis')).length, 1);
  assert.deepEqual(await folders(dest, 'temporario'), []);
  await browserLauncher.close(a.id);
});

test('perfil não abre enquanto é restaurado', async (t) => {
  const { service, add, run, browserLauncher, profileManager, api } = await setup(t);
  const a = await add('A', { grande: Buffer.alloc(40 * 1024 * 1024, 1) });
  const backup = await run();
  await service.startRestore(backup.id, { profileId: a.id, overwrite: true });
  while (true) {
    try { service.assertNotRestoring(a.id); await sleep(1); } catch { break; }
  }
  await assert.rejects(browserLauncher.open(a), { code: 'PROFILE_RESTORING' });
  assert.equal((await api('DELETE', `/profiles/${a.id}`)).body.error.code, 'PROFILE_RESTORING');
  await service.idle();
  assert.equal(browserLauncher.isOpen(a.id), false);
  assert.equal((await service.status()).last_restore.restored.length, 1);
  assert.ok(profileManager.getProfileById(a.id));
});

test('perfil que existe só é trocado com confirmação, e dá para desfazer e refazer', async (t) => {
  const { service, add, run, restore, profileManager, api } = await setup(t);
  const a = await add('Antes');
  const backup = await run();
  profileManager.updateProfile(a.id, { name: 'Depois' });
  await put(a.userDataDir, { 'Default/Network/Cookies': 'login de hoje', extra: '1' });

  const refused = await api('POST', `/backup/list/${backup.id}/restore`, { profile_id: a.id });
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'PROFILE_EXISTS']);
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'login de hoje');

  await restore(backup.id, { profileId: a.id, overwrite: true });
  assert.equal(profileManager.getProfileById(a.id).name, 'Antes');
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'login de Antes');
  assert.ok(!await exists(a.userDataDir, 'extra'));

  const { undo } = await service.status();
  assert.deepEqual(undo.map((u) => u.name), ['Depois']);
  assert.equal((await api('POST', `/backup/undo/${undo[0].id}`)).status, 200);
  assert.equal(profileManager.getProfileById(a.id).name, 'Depois');
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'login de hoje');
  const again = (await service.status()).undo;
  assert.deepEqual(again.map((u) => u.name), ['Antes']); // o "desfazer" também pode ser desfeito
});

test('restaurar todos: por padrão só os que faltam', async (t) => {
  const { add, run, restore, profileManager, proxyStore } = await setup(t);
  const a = await add('A', {}, PROXY);
  const b = await add('B');
  proxyStore.create({ proxy: '5.6.7.8:80:x:solto' });
  const backup = await run();
  for (const { id } of [a, b]) profileManager.trashProfile(id);
  await profileManager.deleteProfile(a.id);
  for (const { id } of proxyStore.list()) proxyStore.delete(id);
  const missing = await restore(backup.id, { overwrite: false });
  assert.deepEqual(missing.restored.map((p) => p.name), ['A']);
  assert.deepEqual(missing.skipped.map((p) => [p.name, p.reason]), [['B', 'ainda existe']]); // está na lixeira
  assert.equal(proxyStore.list().length, 2); // o proxy sem perfil também volta
  const all = await restore(backup.id, { overwrite: true });
  assert.equal(all.restored.length, 2);
  assert.equal(profileManager.countProfiles(), 2);
});

test('arquivo corrompido no backup: recusa, não altera nada, e o próximo backup refaz a cópia', async (t) => {
  const { service, add, run, restore, dest, profileManager } = await setup(t);
  const a = await add('A');
  const backup = await run();
  const [copy] = await folders(dest, 'perfis');
  const file = path.join(dest, 'perfis', copy, 'arquivos/Default/Network/Cookies');
  await fs.writeFile(file, 'LOGIN de A'); // mesmo tamanho, outro conteúdo
  await put(a.userDataDir, { 'Default/Network/Cookies': 'atual' });
  const result = await restore(backup.id, { profileId: a.id, overwrite: true });
  assert.deepEqual(result.restored, []);
  assert.match(result.skipped[0].reason, /danificado/);
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'atual');
  assert.deepEqual((await service.status()).undo, []);
  assert.ok(profileManager.getProfileById(a.id));

  await put(a.userDataDir, { 'Default/Network/Cookies': 'login de A' });
  const next = await run();
  assert.equal((await restore(next.id, { profileId: a.id, overwrite: true })).restored.length, 1);
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'login de A');
});

test('cópia sem mudança é relida por inteiro de tempos em tempos e refeita se estragou', async (t) => {
  const { add, run, dest } = await setup(t);
  await add('A');
  await run();
  const [copy] = await folders(dest, 'perfis');
  const dir = path.join(dest, 'perfis', copy);
  await fs.writeFile(path.join(dir, 'arquivos/Default/Network/Cookies'), 'LOGIN de A');
  const old = new Date(Date.now() - 3 * 86400000);
  await fs.utimes(path.join(dir, 'manifest.json'), old, old);
  await run();
  const copies = await folders(dest, 'perfis');
  assert.equal(copies.length, 2);
  assert.equal(await read(dest, 'perfis', copies.sort().at(-1), 'arquivos/Default/Network/Cookies'), 'login de A');
});

test('banco corrompido ou manifesto quebrado no backup: aviso, sem estragar nada', async (t) => {
  const { service, add, run, restore, dest } = await setup(t);
  const a = await add('A');
  const backup = await run();
  const db = path.join(dest, 'backups', backup.id, 'profiles.db');
  const bytes = await fs.readFile(db);
  bytes[200] ^= 0xff;
  await fs.writeFile(db, bytes);
  assert.match((await restore(backup.id, { profileId: a.id, overwrite: true })).error, /danificado/);
  await fs.writeFile(path.join(dest, 'backups', backup.id, 'manifest.json'), '{"kind":');
  assert.deepEqual(await service.list(), [{ id: backup.id, damaged: true }]);
  await assert.rejects(service.get(backup.id), { code: 'BACKUP_CORRUPTED' });
  await run(); // um backup estragado não impede os próximos
});

test('caminho malicioso no manifesto é recusado', async (t) => {
  for (const bad of ['../fora.txt', 'a/../../fora.txt', '/etc/x', 'C:/Windows/x', 'C:x', '\\\\servidor\\x', 'a\\..\\..\\x', 'x:oculto',
    'NUL', 'con.txt', 'a/', '', '.', '..', 'a//b', 'a./b', '.. /x', 'a\0b', null, 5]) {
    assert.equal(isSafeRelative(bad), false, String(bad));
    if (typeof bad === 'string') assert.throws(() => resolveInside('C:/base', bad), String(bad));
  }
  assert.ok(isSafeRelative('Default/Local Storage/leveldb/000003.log'));

  const { service, add, run, restore, dest, outside } = await setup(t);
  const a = await add('A');
  const backup = await run();
  await fs.writeFile(path.join(dest, 'isca.txt'), 'x');
  await forgeCopy(dest, (m) => { m.files[0] = { path: '../../../isca.txt', size: 1, mtime: 1, sha256: sha256('x') }; });
  const result = await restore(backup.id, { profileId: a.id, overwrite: true });
  assert.match(result.skipped[0].reason, /danificado/);
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'login de A');

  const main = path.join(dest, 'backups', backup.id, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(main, 'utf8'));
  manifest.profiles[0].copy = '..';
  await fs.writeFile(main, JSON.stringify(manifest));
  await assert.rejects(service.startRestore(backup.id, { profileId: a.id, overwrite: true }), { code: 'BACKUP_CORRUPTED' });
  await assert.rejects(service.get('..'), /inválido/);
  assert.deepEqual((await fs.readdir(outside)).sort(), ['destino']);
});

test('guarda só os últimos, e nunca apaga o que não é do programa', async (t) => {
  const { service, add, run, dest } = await setup(t);
  const a = await add('A');
  await service.configure({ keep: 2 });
  await run();
  // Nomes iguais aos do programa, mas sem manifesto, com manifesto alheio ou de outra instalação.
  const [ours] = await folders(dest, 'backups');
  for (const kind of ['backups', 'perfis', 'temporario']) {
    await put(path.join(dest, kind, '2020-01-01T00-00-00-000Z'), { 'foto.jpg': 'minha' });
    await put(path.join(dest, kind, '2020-01-02T00-00-00-000Z'), { 'manifest.json': '{"name":"site"}', 'foto.jpg': 'minha' });
  }
  const foreign = path.join(dest, 'backups', '2020-01-03T00-00-00-000Z');
  await fs.cp(path.join(dest, 'backups', ours), foreign, { recursive: true });
  const manifest = JSON.parse(await fs.readFile(path.join(foreign, 'manifest.json'), 'utf8'));
  await fs.writeFile(path.join(foreign, 'manifest.json'), JSON.stringify({ ...manifest, source: 'outra', created_at: '2020-01-03T00:00:00.000Z' }));
  const firstCopy = (await folders(dest, 'perfis')).find((n) => n.startsWith(a.id));

  for (let i = 0; i < 3; i += 1) {
    await put(a.userDataDir, { 'Default/Network/Cookies': `versão ${i}` });
    await run();
  }
  const own = (await service.list()).filter((b) => b.own);
  assert.equal(own.length, 2);
  for (const kind of ['backups', 'perfis', 'temporario']) {
    for (const day of ['01', '02']) assert.equal(await read(dest, kind, `2020-01-${day}T00-00-00-000Z`, 'foto.jpg'), 'minha');
  }
  assert.ok(await exists(foreign, 'profiles.db'));
  const copies = (await folders(dest, 'perfis')).filter((n) => n.startsWith(a.id));
  assert.equal(copies.length, 3); // as 2 dos backups guardados e a que o backup da outra instalação usa
  assert.ok(copies.includes(firstCopy));
});

test('disco cheio: avisa, apaga a sobra e mantém o backup anterior', async (t) => {
  const { service, add, run, restore, dest } = await setup(t);
  const a = await add('A');
  const good = await run();
  const copies = await folders(dest, 'perfis');
  await put(a.userDataDir, { novo: 'n'.repeat(5000) });
  const attempt = async () => {
    await service.start();
    await service.idle();
    assert.match((await service.status()).last_error, /Não há espaço/);
    assert.deepEqual((await service.list()).map((b) => b.id), [good.id]);
    assert.deepEqual(await folders(dest, 'perfis'), copies);
    assert.deepEqual(await folders(dest, 'temporario'), []);
  };

  const statfs = t.mock.method(fs, 'statfs', async () => ({ bavail: 10, bsize: 4096 }));
  await attempt();
  statfs.mock.restore();

  const realOpen = fs.open;
  const open = t.mock.method(fs, 'open', async (file, ...rest) => { // enche no meio da cópia
    if (String(file).includes('temporario') && String(file).endsWith('novo') && !String(file).endsWith('.json.novo')) {
      throw Object.assign(new Error('disco cheio'), { code: 'ENOSPC' });
    }
    return realOpen.call(fs, file, ...rest);
  });
  await attempt();
  open.mock.restore();

  assert.equal((await restore(good.id, { profileId: a.id, overwrite: true })).restored.length, 1);
  await run();
});

test('destino ausente: avisa e não grava em outro disco com a mesma letra', async (t) => {
  const { service, add, run, dest, outside, api } = await setup(t);
  await add('A');
  await run();
  await fs.rename(dest, path.join(outside, 'desligado'));
  const refused = await api('POST', '/backup/run');
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'BACKUP_DESTINATION_MISSING']);
  assert.equal(await exists(dest), false);
  await fs.mkdir(dest); // outro pendrive com o mesmo caminho
  await assert.rejects(service.start(), { code: 'BACKUP_DESTINATION_MISSING' });
  assert.deepEqual(await fs.readdir(dest), []);
  assert.match((await service.status()).destination.error, /ligue o HD/);
  await fs.rmdir(dest);
  await fs.rename(path.join(outside, 'desligado'), dest);
  await run();
  assert.equal((await service.list()).length, 2);
});

test('escolha da pasta: valida, cria subpasta se já houver arquivos e avisa do mesmo disco', async (t) => {
  const { service, dir, outside, api } = await setup(t);
  assert.equal((await service.status()).destination.same_disk, true);
  for (const bad of ['relativa/pasta', '', dir, path.join(dir, 'x'), path.join(dir.toUpperCase(), 'x')]) {
    assert.equal((await api('PUT', '/backup/settings', { destination: bad })).status, 400, bad);
  }
  for (const keep of [0, -1, 1.5, '7', 101]) assert.equal((await api('PUT', '/backup/settings', { keep })).status, 400);
  const used = path.join(outside, 'OneDrive - Pessoal');
  await put(used, { 'foto.jpg': 'minha' });
  const { destination } = await service.configure({ destination: used });
  assert.equal(destination.path, path.join(used, 'Backup do Ads Profiles'));
  assert.equal(destination.synced, true);
  assert.deepEqual((await service.configure({ destination: destination.path })).destination.path, destination.path);
  assert.equal((await api('POST', '/backup/pick-folder')).status, 404); // só no aplicativo
});

test('queda no meio da cópia: o backup anterior vale, a sobra é apagada e o próximo aproveita o que já copiou', async (t) => {
  const { add, run, dest, dir, service, outside } = await setup(t);
  await add('A');
  const good = await run();
  for (let i = 0; i < 6; i += 1) await add(`P${i}`, { grande: Buffer.alloc(8 * 1024 * 1024, i) });

  // Outro processo, com uma cópia dos dados, morto de verdade enquanto copia.
  const twin = path.join(outside, 'dados');
  await fs.mkdir(twin);
  const db = new Database(path.join(dir, 'profiles.db'));
  await db.backup(path.join(twin, 'profiles.db'));
  db.close();
  await fs.cp(path.join(dir, 'profiles'), path.join(twin, 'profiles'), { recursive: true });
  await fs.copyFile(path.join(dir, 'backup.json'), path.join(twin, 'backup.json'));
  const server = pathToFileURL(path.resolve(import.meta.dirname, '../src/server.js')).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { startServer } = await import(${JSON.stringify(server)});
    const d = ${JSON.stringify(twin)};
    const { backupService } = await startServer({ host: '127.0.0.1', port: 0, dbPath: d + '/profiles.db', profilesPath: d + '/profiles',
      logPath: d + '/app.log', maxConcurrentBrowsers: 1, headless: true, allowedOrigins: [] });
    await backupService.start();
  `], { stdio: 'ignore' });
  const deadline = Date.now() + 20000;
  while ((await folders(dest, 'perfis')).length < 3 && Date.now() < deadline) await sleep(2);
  child.kill('SIGKILL');
  await new Promise((resolve) => { child.once('exit', resolve); });
  const finished = (await folders(dest, 'perfis')).length;
  assert.ok(finished >= 3 && finished < 7, `morreu com ${finished} cópias prontas`);
  assert.ok((await folders(dest, 'temporario')).length > 0, 'devia haver sobra');

  assert.deepEqual((await service.list()).map((b) => [b.id, b.damaged]), [[good.id, false]]);
  await run();
  // Se a morte foi bem na criação da pasta, sobra uma sem conteúdo: sai na próxima, depois de uma hora.
  for (const name of await folders(dest, 'temporario')) {
    const left = path.join(dest, 'temporario', name);
    assert.deepEqual((await fs.readdir(left)).filter((file) => file !== 'manifest.json.novo'), []);
  }
  assert.equal((await folders(dest, 'perfis')).length, 7);
  assert.equal((await service.list()).length, 2);
});

test('queda no meio da restauração: ao ligar de novo o perfil volta ao que era', async (t) => {
  const { service, add, run, restore, profileManager, dir } = await setup(t);
  const a = await add('Antes');
  const backup = await run();
  profileManager.updateProfile(a.id, { name: 'Hoje' });
  await put(a.userDataDir, { 'Default/Network/Cookies': 'login de hoje' });
  // Depois que a pasta nova entra, tudo falha, inclusive a arrumação: é como o programa morrer ali.
  const realRename = fs.rename;
  let dead = false;
  const rename = t.mock.method(fs, 'rename', async (from, to) => {
    if (dead) throw new Error('morto');
    await realRename.call(fs, from, to);
    if (to === a.userDataDir) dead = true;
  });
  const result = await restore(backup.id, { profileId: a.id, overwrite: true });
  assert.equal(result.restored.length, 0);
  rename.mock.restore();
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'login de Antes'); // ficou trocado pela metade
  await service.recover();
  assert.equal(profileManager.getProfileById(a.id).name, 'Hoje');
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'login de hoje');
  assert.deepEqual(await fs.readdir(path.join(dir, 'antes-de-restaurar')), []);
  assert.deepEqual((await service.status()).undo, []);
});

test('chaves da pasta de dados entram no backup e só voltam se faltarem', async (t) => {
  const { add, run, restore, dir, dest } = await setup(t);
  const a = await add('A');
  await put(dir, { 'proxy.key': 'chave protegida', 'app.log': 'log' });
  const backup = await run();
  const inside = await fs.readdir(path.join(dest, 'backups', backup.id, 'chaves'));
  assert.deepEqual(inside, ['proxy.key']); // nem banco, nem configuração, nem log
  await fs.writeFile(path.join(dir, 'proxy.key'), 'chave nova');
  await restore(backup.id, { profileId: a.id, overwrite: true });
  assert.equal(await read(dir, 'proxy.key'), 'chave nova');
  await fs.rm(path.join(dir, 'proxy.key'));
  await restore(backup.id, { profileId: a.id, overwrite: true });
  assert.equal(await read(dir, 'proxy.key'), 'chave protegida');
});

test('senha do proxy que não abre: o perfil volta e o proxy pede a senha de novo', async (t) => {
  const { add, run, restore, profileManager, proxyStore } = await setup(t);
  const a = await add('A', {}, PROXY);
  const backup = await run();
  profileManager.trashProfile(a.id);
  await profileManager.deleteProfile(a.id);
  proxyStore.delete(proxyStore.list()[0].id);
  const unreadable = t.mock.method(proxyStore, 'getConnection', () => { throw new Error('chave de outro Windows'); });
  const result = await restore(backup.id, { profileId: a.id });
  assert.deepEqual(result.needs_password, ['A']);
  unreadable.mock.restore();
  assert.equal(profileManager.getProfileById(a.id).proxy, PROXY); // não apaga: a falha pode ser passageira
  assert.equal(await read(a.userDataDir, 'Default/Network/Cookies'), 'login de A');
});

test('pasta que morreu ao nascer sai depois de uma hora; com qualquer outra coisa dentro, fica', async (t) => {
  const { add, run, dest } = await setup(t);
  await add('A');
  const temporary = path.join(dest, 'temporario');
  await put(temporary, { 'metade/manifest.json.novo': '{"ki', 'alheia/foto.jpg': 'x', 'alheia/manifest.json.novo': '', 'agora/manifest.json.novo': '' });
  await fs.mkdir(path.join(temporary, 'vazia'));
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const name of ['metade', 'alheia', 'vazia']) await fs.utimes(path.join(temporary, name), old, old);
  await run();
  assert.deepEqual((await folders(dest, 'temporario')).sort(), ['agora', 'alheia']);
  assert.deepEqual((await fs.readdir(path.join(temporary, 'alheia'))).sort(), ['foto.jpg', 'manifest.json.novo']);
});

test('restaura numa instalação nova, que ainda não tem a pasta dos perfis', async (t) => {
  const old = await setup(t);
  const a = await old.add('A');
  const backup = await old.run();
  const fresh = await setup(t);
  await fresh.service.configure({ destination: old.dest });
  assert.equal((await fresh.restore(backup.id, { profileId: a.id })).restored.length, 1);
  const { userDataDir } = fresh.profileManager.getProfileById(a.id);
  assert.equal(await read(userDataDir, 'Default/Network/Cookies'), 'login de A');
});

test('backup de um banco antigo é atualizado numa cópia, sem mudar o backup', async (t) => {
  const { add, run, restore, dest, profileManager } = await setup(t);
  const a = await add('A');
  const backup = await run();
  const file = path.join(dest, 'backups', backup.id, 'profiles.db');
  const db = new Database(file); // volta à versão 7, de antes da semente
  db.exec('DROP TABLE purchases; DROP TABLE purchase_orders; DROP TABLE IF EXISTS secrets_cleanup; DROP INDEX idx_profiles_seed; ALTER TABLE profiles DROP COLUMN seed; ALTER TABLE profiles DROP COLUMN hardware_identity; ALTER TABLE profiles DROP COLUMN identity_slot; PRAGMA user_version = 7;');
  db.close();
  const main = path.join(dest, 'backups', backup.id, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(main, 'utf8'));
  const bytes = await fs.readFile(file);
  Object.assign(manifest.files.find((f) => f.path === 'profiles.db'), { size: bytes.length, sha256: sha256(bytes) });
  await fs.writeFile(main, JSON.stringify(manifest));
  profileManager.trashProfile(a.id);
  await profileManager.deleteProfile(a.id);
  assert.equal((await restore(backup.id, { profileId: a.id })).restored.length, 1);
  assert.ok(profileManager.getProfileById(a.id).seed > 0);
  assert.deepEqual(await fs.readFile(file), bytes);
});

test('uma tarefa por vez, e desligar no meio não estraga nada', async (t) => {
  const { service, add, dest } = await setup(t);
  await add('A', { grande: Buffer.alloc(30 * 1024 * 1024) });
  await service.start();
  await assert.rejects(service.start(), { code: 'BACKUP_BUSY' });
  await assert.rejects(service.configure({ destination: dest }), { code: 'BACKUP_BUSY' });
  await service.stop();
  assert.deepEqual(await folders(dest, 'backups'), []);
  assert.deepEqual(await folders(dest, 'temporario'), []);
  await assert.rejects(service.start(), { code: 'SHUTTING_DOWN' });
});

test('automático: uma vez por dia, e tenta de novo depois de uma hora se falhar', async (t) => {
  const outside = await fs.mkdtemp(path.join(process.env.TEMP ?? '/tmp', 'backup-auto-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: Date.now() });
  const { backupService: service } = await startTestBackend(t, { backupPath: path.join(outside, 'padrao') });
  const start = t.mock.method(service, 'start');
  const pass = async (minutes) => { t.mock.timers.tick(minutes * 60000); await service.idle(); await new Promise(setImmediate); await service.idle(); };
  await pass(1);
  assert.equal(start.mock.callCount(), 0);
  await pass(2);
  assert.equal(start.mock.callCount(), 1);
  assert.equal((await service.list()).length, 1);
  await pass(19 * 60);
  assert.equal(start.mock.callCount(), 1);
  await pass(90);
  assert.equal(start.mock.callCount(), 2);
  await fs.rename(path.join(outside, 'padrao'), path.join(outside, 'sumiu'));
  await pass(21 * 60);
  const failed = start.mock.callCount();
  await pass(20);
  assert.equal(start.mock.callCount(), failed);
  await pass(60);
  assert.equal(start.mock.callCount(), failed + 1);
  await service.configure({ automatic: false });
  await pass(30 * 60);
  assert.equal(start.mock.callCount(), failed + 1);
});
