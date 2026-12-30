import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';
import { COMPANY_B, startFakeAccounts } from './fakeAccounts.js';

const HOUR_MS = 60 * 60 * 1000;
const ANA = { email: 'ana@teste.com', password: 'senha certa' };
const BIA = { email: 'bia@teste.com', password: 'senha certa' };

/** Liga e religa o programa na mesma pasta, como quem o fecha e abre. */
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'perfis-conta-'));
  for (const level of ['debug', 'info', 'warn', 'error']) t.mock.method(console, level, () => {});
  const fake = await startFakeAccounts(t);
  const clock = { ahead: 0 };
  let backend = null;
  const stop = async () => {
    await backend?.stop();
    backend = null;
  };
  t.after(async () => {
    await stop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const start = async (overrides = {}) => {
    await stop();
    backend = await startServer({
      host: '127.0.0.1', port: 0, dbPath: path.join(dir, 'profiles.db'), profilesPath: path.join(dir, 'profiles'),
      logPath: path.join(dir, 'app.log'), maxConcurrentBrowsers: 10, headless: true, allowedOrigins: [],
      account: fake.account, now: () => Date.now() + clock.ahead, ...overrides,
    });
    return backend;
  };
  const api = async (method, route, body) => {
    const res = await fetch(backend.url + route, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const names = async () => (await api('GET', '/profiles')).body.map(({ name }) => name);
  return { dir, fake, clock, start, stop, api, names, backend: () => backend };
}

test('sem login, só respondem a saúde, a tela e a conta', async (t) => {
  const { start, api, fake } = await setup(t);
  const { url } = await start();
  for (const [method, route] of [
    ['GET', '/profiles'], ['POST', '/profiles'], ['GET', '/profiles/x'], ['PUT', '/profiles/x'], ['DELETE', '/profiles/x'],
    ['POST', '/profiles/x/open'], ['POST', '/profiles/x/close'], ['POST', '/PROFILES/x/open/'], ['GET', '/trash'], ['POST', '/trash/x/restore'],
    ['GET', '/proxies'], ['POST', '/proxies'], ['POST', '/proxies/import'], ['POST', '/proxies/x/test'], ['POST', '/proxies/x/copy'],
    ['GET', '/status'], ['GET', '/engine'], ['GET', '/secrets'], ['POST', '/browsers/close-all'], ['GET', '/nao-existe'],
    ['GET', '/backup'], ['PUT', '/backup/settings'], ['POST', '/backup/run'], ['GET', '/backup/list'], ['POST', '/backup/list/x/restore'], ['POST', '/backup/undo/x'],
  ]) {
    const { status, body } = await api(method, route);
    assert.deepEqual([status, body.error.code], [401, 'LOGIN_REQUIRED'], `${method} ${route}`);
  }
  assert.equal((await api('GET', '/health')).status, 200);
  assert.equal((await fetch(`${url}/entrar.html`)).status, 200);
  assert.equal((await api('GET', '/account')).body.status, 'signed_out');

  // Um site aberto em qualquer navegador desta máquina não consegue tentar senhas.
  const foreign = await fetch(`${url}/account/login`, { method: 'POST', headers: { origin: 'https://mau.com', 'content-type': 'application/json' }, body: JSON.stringify(ANA) });
  assert.equal(foreign.status, 403);
  assert.equal(fake.requests.length, 0);
});

test('entra, continua dentro ao reabrir e sai', async (t) => {
  const { start, api, names, fake, dir } = await setup(t);
  await start();
  assert.deepEqual((await api('POST', '/account/login', { ...ANA, password: 'errada' })).body.error,
    { code: 'SENHA_ERRADA', message: 'E-mail ou senha incorretos.' });
  assert.equal((await api('POST', '/account/login', { email: 'ana@teste.com' })).status, 400);

  const entered = await api('POST', '/account/login', ANA);
  assert.equal(entered.status, 200);
  assert.deepEqual([entered.body.status, entered.body.email, entered.body.max_profiles], ['active', 'ana@teste.com', 10]);
  assert.equal((await api('POST', '/account/login', BIA)).body.error.code, 'ALREADY_SIGNED_IN');
  assert.equal((await api('POST', '/profiles', { name: 'Loja' })).status, 201);

  const [token] = fake.sessions.keys();
  const saved = await fs.readFile(path.join(dir, 'sessao.json'), 'utf8');
  if (process.platform === 'win32') assert.ok(!saved.includes(Buffer.from(token).toString('base64')) && !saved.includes(token));
  assert.ok(!JSON.stringify(entered.body).includes(token));
  assert.ok(!(await fs.readFile(path.join(dir, 'app.log'), 'utf8')).match(/senha certa|token-/));

  fake.down = true; // reabre mesmo sem internet
  await start();
  assert.deepEqual(await names(), ['Loja']);
  fake.down = false;

  assert.equal((await api('POST', '/account/logout')).body.status, 'signed_out');
  assert.equal((await api('GET', '/profiles')).status, 401);
  await start();
  assert.equal((await api('GET', '/account')).body.status, 'signed_out');
});

test('quem já usava fica com os perfis, e outra empresa não os vê', async (t) => {
  const { start, api, names, dir } = await setup(t);
  await start({ account: undefined });
  assert.deepEqual((await api('GET', '/account')).body, { enabled: false });
  await api('POST', '/profiles', { name: 'Antigo' });
  await api('POST', '/proxies', { proxy: '1.2.3.4:80:maria:segredo' });

  await start();
  await api('POST', '/account/login', ANA);
  assert.deepEqual(await names(), ['Antigo']);
  assert.equal((await api('GET', '/proxies')).body.length, 1);
  assert.equal((await fs.readdir(dir)).filter((name) => name.endsWith('.bak')).length, 1);

  await api('POST', '/account/logout');
  await api('POST', '/account/login', BIA);
  assert.deepEqual(await names(), []);
  assert.equal((await api('GET', '/proxies')).body.length, 0);
  await api('POST', '/profiles', { name: 'Da Bia' });
  assert.equal((await fs.readdir(path.join(dir, 'empresas', COMPANY_B, 'profiles'))).length, 1);

  await api('POST', '/account/logout');
  await api('POST', '/account/login', ANA);
  assert.deepEqual(await names(), ['Antigo']);
  assert.equal((await fs.readdir(dir)).filter((name) => name.endsWith('.bak')).length, 1);

  // Sem saber quem é o dono, ninguém entra: melhor que entregar os perfis à conta errada.
  await api('POST', '/account/logout');
  await fs.writeFile(path.join(dir, 'empresa.json'), 'lixo');
  assert.equal((await api('POST', '/account/login', BIA)).status, 500);
  assert.equal((await api('GET', '/profiles')).status, 401);
});

test('limite do plano ao criar, importar e restaurar', async (t) => {
  const { start, api, fake, backend } = await setup(t);
  fake.maxProfiles = 2;
  await start();
  await api('POST', '/account/login', ANA);
  const results = await Promise.all(['a', 'b', 'c', 'd'].map((name) => api('POST', '/profiles', { name })));
  assert.deepEqual(results.map(({ status }) => status).sort(), [201, 201, 409, 409]);
  assert.equal(results.find(({ status }) => status === 409).body.error.code, 'PROFILE_LIMIT_REACHED');

  const [first] = (await api('GET', '/profiles')).body;
  await assert.rejects(backend().profileManager.importProfile({ name: 'importado' }), { code: 'PROFILE_LIMIT_REACHED' });
  await api('DELETE', `/profiles/${first.id}`);
  await api('POST', '/profiles', { name: 'e' });
  assert.equal((await api('POST', `/trash/${first.id}/restore`)).body.error.code, 'PROFILE_LIMIT_REACHED');
  assert.equal((await api('GET', '/trash')).body.length, 1);

  fake.maxProfiles = 3; // aumentou o plano: vale na hora
  assert.equal((await api('POST', `/trash/${first.id}/restore`)).status, 200);
});

/** Pasta de backup fora da pasta de dados, e atalhos que esperam a tarefa terminar. */
async function withBackup(t, { api, start, backend }) {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'conta-backup-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const backupPath = path.join(outside, 'Backup');
  await start({ backupPath });
  // O serviço de quem está dentro agora, pela API: é assim que a tela vê.
  const idle = async () => {
    for (;;) {
      const { body } = await api('GET', '/backup');
      if (!body.job) return body;
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }
  };
  const run = async () => {
    assert.equal((await api('POST', '/backup/run')).status, 202);
    assert.equal((await idle()).last_error, null);
    return (await api('GET', '/backup/list')).body[0];
  };
  const restore = async (id, body = {}) => {
    const { status } = await api('POST', `/backup/list/${id}/restore`, body);
    assert.equal(status, 202);
    return (await idle()).last_restore;
  };
  return { outside, backupPath, run, restore, backend };
}

test('restaurar um backup respeita o limite do plano', async (t) => {
  const context = await setup(t);
  const { api, fake, names } = context;
  fake.maxProfiles = 3;
  const { run, restore } = await withBackup(t, context);
  await api('POST', '/account/login', ANA);
  const ids = [];
  for (const name of ['a', 'b', 'c']) ids.push((await api('POST', '/profiles', { name })).body.id);
  const { id } = await run();
  for (const profileId of ids) await api('DELETE', `/profiles/${profileId}`);
  await api('DELETE', `/trash/${ids[0]}`); // um apagado de vez, dois na lixeira

  fake.maxProfiles = 1; // o plano diminuiu
  await context.backend().account.renew();
  const partial = await restore(id, { overwrite: true });
  assert.equal(partial.restored.length, 1);
  assert.equal(partial.skipped.length, 2);
  assert.match(partial.skipped[0].reason, /O seu plano permite até 1 perfis/);
  assert.equal((await names()).length, 1);

  // Trocar um que já conta não precisa de vaga.
  const [active] = (await api('GET', '/profiles')).body;
  assert.equal((await restore(id, { profile_id: active.id, overwrite: true })).restored.length, 1);

  fake.maxProfiles = 3; // aumentou o plano: vale na hora
  await restore(id, { overwrite: true });
  assert.deepEqual((await names()).sort(), ['a', 'b', 'c']);
});

test('backup: a sessão não vai junto, e uma conta não vê os backups da outra', async (t) => {
  const context = await setup(t);
  const { api, names } = context;
  const { outside, backupPath, run, restore } = await withBackup(t, context);
  await api('POST', '/account/login', ANA);
  await api('POST', '/proxies', { proxy: '1.2.3.4:80:maria:segredo' });
  await api('POST', '/profiles', { name: 'Da Ana' });
  const fromAna = await run();
  const files = await fs.readdir(outside, { recursive: true });
  assert.ok(files.some((file) => file.endsWith('profiles.db')));
  if (process.platform === 'win32') assert.ok(files.some((file) => path.basename(file) === 'proxies.key'));
  assert.deepEqual(files.filter((file) => /(sessao|empresa|instalacao)\.json$/.test(file)), []);

  // A Bia tem a própria pasta. Se escolher a da Ana, continua sem ver nada dela.
  await api('POST', '/account/logout');
  await api('POST', '/account/login', BIA);
  await api('POST', '/profiles', { name: 'Da Bia' });
  await run();
  assert.equal((await api('GET', '/backup')).body.destination.path, `${backupPath} (${COMPANY_B.slice(0, 8)})`);
  assert.equal((await api('PUT', '/backup/settings', { destination: backupPath })).status, 200);
  assert.deepEqual((await api('GET', '/backup/list')).body, []);
  assert.equal((await api('GET', `/backup/list/${fromAna.id}`)).status, 404);
  assert.equal((await api('POST', `/backup/list/${fromAna.id}/restore`, {})).status, 404);
  assert.deepEqual(await names(), ['Da Bia']);
  const fromBia = await run();

  await api('POST', '/account/logout');
  await api('POST', '/account/login', ANA);
  assert.deepEqual((await api('GET', '/backup/list')).body.map(({ id }) => id), [fromAna.id]);
  assert.equal((await api('GET', `/backup/list/${fromBia.id}`)).status, 404);
  assert.equal((await restore(fromAna.id, { overwrite: true })).restored.length, 1);
});

test('backups de antes de haver contas ficam com quem ficou com os perfis', async (t) => {
  const context = await setup(t);
  const { api, start } = context;
  const { backupPath, run } = await withBackup(t, { ...context, start: (options) => start({ ...options, account: undefined }) });
  await api('POST', '/profiles', { name: 'Antigo' });
  const old = await run();
  await start({ backupPath });
  await api('POST', '/account/login', ANA);
  assert.deepEqual((await api('GET', '/backup/list')).body.map(({ id }) => id), [old.id]);
  await api('POST', '/account/logout');
  await api('POST', '/account/login', BIA);
  await api('PUT', '/backup/settings', { destination: backupPath });
  assert.deepEqual((await api('GET', '/backup/list')).body, []);
});

test('desconectado pelo site: a renovação fecha tudo', async (t) => {
  const { start, api, fake, backend } = await setup(t);
  await start();
  await api('POST', '/account/login', ANA);
  const { body: profile } = await api('POST', '/profiles', { name: 'Aberto', engine: 'playwright' });
  assert.equal((await api('POST', `/profiles/${profile.id}/open`)).status, 200);
  assert.equal((await api('GET', '/account')).body.open, 1);
  fake.sessions.clear();
  await backend().account.renew();
  assert.equal(backend().openCount, 0);
  assert.equal((await api('GET', '/profiles')).status, 401);
  await start();
  assert.equal((await api('GET', '/account')).body.status, 'signed_out');
});

test('sem internet: funciona até 3 dias e volta sozinho', async (t) => {
  const { start, api, fake, clock, names } = await setup(t);
  await start();
  await api('POST', '/account/login', ANA);
  const { body: profile } = await api('POST', '/profiles', { name: 'Loja', engine: 'playwright' });
  const open = () => api('POST', `/profiles/${profile.id}/open`);
  fake.down = true;

  clock.ahead = 71 * HOUR_MS;
  assert.equal((await open()).status, 200);
  await api('POST', `/profiles/${profile.id}/close`);

  clock.ahead = 73 * HOUR_MS;
  assert.equal((await open()).body.error.code, 'ACCOUNT_CHECK_NEEDED');
  assert.deepEqual(await names(), ['Loja']);

  clock.ahead = -2 * HOUR_MS; // atrasar o relógio não estica o prazo
  assert.equal((await open()).body.error.code, 'ACCOUNT_CHECK_NEEDED');

  clock.ahead = 73 * HOUR_MS; // relógio adiantado em relação ao servidor: não atrapalha
  fake.down = false;
  assert.equal((await open()).status, 200);
});

test('plano vencido: vê a lista, não abre, e volta ao renovar', async (t) => {
  const { start, api, fake, names } = await setup(t);
  fake.paidUntil = new Date(Date.now() - HOUR_MS).toISOString();
  await start();
  assert.equal((await api('POST', '/account/login', ANA)).body.status, 'expired');
  const { body: profile } = await api('POST', '/profiles', { name: 'Loja', engine: 'playwright' });
  assert.equal((await api('POST', `/profiles/${profile.id}/open`)).body.error.code, 'ACCOUNT_EXPIRED');
  assert.equal((await api('POST', `/PROFILES/${profile.id}/OPEN/`)).body.error.code, 'ACCOUNT_EXPIRED');
  assert.deepEqual(await names(), ['Loja']);
  fake.paidUntil = new Date(Date.now() + HOUR_MS).toISOString();
  assert.equal((await api('POST', `/profiles/${profile.id}/open`)).status, 200);
});

test('suporte: só para quem entrou, e vale com o plano vencido', async (t) => {
  const { start, api, fake } = await setup(t);
  await start();
  assert.deepEqual((await api('POST', '/account/support', { message: 'não abre o perfil' })).status, 401);
  fake.paidUntil = new Date(Date.now() - HOUR_MS).toISOString();
  await api('POST', '/account/login', ANA);
  for (const message of [undefined, '   ', 'oi', {}]) assert.equal((await api('POST', '/account/support', { message })).status, 400);
  assert.deepEqual((await api('POST', '/account/support', { message: '  não abre o perfil ' })).body, { sent: true });
  assert.deepEqual(fake.support, [[ANA.email, 'não abre o perfil']]);
  fake.down = true;
  assert.equal((await api('POST', '/account/support', { message: 'não abre o perfil' })).body.error.code, 'ACCOUNT_OFFLINE');
});

test('autorização alterada é recusada', async (t) => {
  const { start, stop, api, fake, dir } = await setup(t);
  await start();
  const raise = (text) => {
    const [content, signature] = text.split('.');
    const data = JSON.parse(Buffer.from(content, 'base64url'));
    data.limites.perfis = 9999;
    return `${Buffer.from(JSON.stringify(data)).toString('base64url')}.${signature}`;
  };
  fake.tamper = raise;
  assert.equal((await api('POST', '/account/login', ANA)).body.error.code, 'BAD_AUTHORIZATION');
  fake.tamper = (text) => text;
  await api('POST', '/account/login', ANA);

  const file = path.join(dir, 'sessao.json');
  const change = async (edit) => {
    await stop();
    const good = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, JSON.stringify(edit(JSON.parse(good))));
    await start();
    const { status } = (await api('GET', '/account')).body;
    await stop();
    await fs.writeFile(file, good);
    return status;
  };
  assert.equal(await change((s) => ({ ...s, autorizacao: raise(s.autorizacao) })), 'signed_out');
  assert.equal(await change((s) => ({ ...s, recebida_em: s.recebida_em + 100 * 24 * HOUR_MS })), 'signed_out');
  // Copiada para outro PC, que tem outra instalação
  const other = JSON.stringify({ id: '33333333-3333-4333-8333-333333333333' });
  const original = await fs.readFile(path.join(dir, 'instalacao.json'), 'utf8');
  await fs.writeFile(path.join(dir, 'instalacao.json'), other);
  assert.equal(await change((s) => s), 'signed_out');
  await fs.writeFile(path.join(dir, 'instalacao.json'), original);
  assert.equal(await change((s) => s), 'active');
});

test('configuração do servidor de contas', async (t) => {
  const { fake } = await setup(t);
  const oneLine = fake.account.publicKey.replaceAll('\n', '\\n');
  assert.deepEqual(loadConfig({ ACCOUNT_URL: `${fake.account.url}/`, ACCOUNT_PUBLIC_KEY: oneLine }).account, fake.account);
  assert.throws(() => loadConfig({ ACCOUNT_URL: 'http://site.com', ACCOUNT_PUBLIC_KEY: oneLine }), /ACCOUNT_URL/);
  assert.throws(() => loadConfig({ ACCOUNT_PUBLIC_KEY: oneLine }), /ACCOUNT_URL/);
  assert.throws(() => loadConfig({ ACCOUNT_URL: 'https://site.com', ACCOUNT_PUBLIC_KEY: 'x' }), /ACCOUNT_PUBLIC_KEY/);
});

test('tela: entrar, aviso do plano, sair e desconexão', async (t) => {
  const { start, api, fake, backend } = await setup(t);
  const { url } = await start();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1320, height: 820 } });
  page.setDefaultTimeout(10000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  const dialogs = [];
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); dialog.accept(); });
  const shot = (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

  await page.goto(url);
  await page.waitForURL('**/entrar.html');
  assert.equal(await page.getByRole('link', { name: 'Criar conta' }).getAttribute('href'), `${fake.account.url}/criar-conta`);
  await page.getByLabel('E-mail').fill(ANA.email);
  await page.getByLabel('Senha', { exact: true }).fill('errada');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByText('E-mail ou senha incorretos.').waitFor();
  await shot('conta-entrar');
  fake.paidUntil = new Date(Date.now() - HOUR_MS).toISOString();
  await page.getByLabel('Senha', { exact: true }).fill(ANA.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByText('Nenhum perfil ainda').waitFor();
  await page.locator('#account').getByText(ANA.email).waitFor();
  await page.getByText('Até 10 perfis').waitFor();
  await page.getByText('O seu plano venceu.').waitFor();
  await shot('conta-vencida');

  fake.paidUntil = null;
  const { body: profile } = await api('POST', '/profiles', { name: 'Loja', engine: 'playwright' });
  await api('POST', `/profiles/${profile.id}/open`);
  await page.reload();
  await page.locator('#account').getByText(ANA.email).waitFor();
  assert.ok(await page.locator('#account-warning').isHidden());
  await shot('conta-menu');
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.waitForURL('**/entrar.html');
  assert.match(dialogs[0], /Sair fecha o perfil aberto/);
  assert.equal(backend().openCount, 0);

  await page.getByLabel('E-mail').fill(ANA.email);
  await page.getByLabel('Senha', { exact: true }).fill(ANA.password);
  await page.keyboard.press('Enter');
  await page.getByText('Loja').waitFor();
  fake.sessions.clear();
  await backend().account.renew();
  await page.waitForURL('**/entrar.html'); // a tela percebe sozinha
  assert.deepEqual(problems, []);
});
