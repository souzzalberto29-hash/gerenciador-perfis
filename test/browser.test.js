import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { startTestBackend } from './helpers.js';

/**
 * Site + proxy falso num servidor só. O navegador abre http://site.teste/, um
 * domínio que não existe: a página só carrega se o pedido passar pelo proxy.
 */
async function startFakeProxy(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const auth = req.headers['proxy-authorization'];
    if (!auth) return res.writeHead(407, { 'proxy-authenticate': 'Basic realm="t"' }).end();
    seen.push({ url: req.url, auth: Buffer.from(auth.split(' ')[1], 'base64').toString(), ua: req.headers['user-agent'] });
    res.writeHead(200, { 'content-type': 'text/html' }).end('<title>ok</title>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, proxy: `127.0.0.1:${server.address().port}:maria:se:nha` };
}

/** Guarda o contexto real que o launcher abre, para o teste inspecionar a página. */
function captureContexts(t) {
  const contexts = new Map();
  const original = chromium.launchPersistentContext;
  t.mock.method(chromium, 'launchPersistentContext', async function capture(dir, options) {
    const context = await original.call(this, dir, options);
    contexts.set(dir, context);
    return context;
  });
  return contexts;
}

test('proxy com senha, fingerprint, isolamento e cookies que persistem', async (t) => {
  const contexts = captureContexts(t);
  const { seen, proxy } = await startFakeProxy(t);
  const { profileManager, browserLauncher } = await startTestBackend(t);
  const fingerprint_config = { userAgent: 'MeuUA/1.0', viewport: { width: 900, height: 600 } };
  const a = await profileManager.createProfile('A', proxy, { fingerprint_config });
  const b = await profileManager.createProfile('B', proxy);

  const visit = async (profile, script) => {
    await browserLauncher.open(profile);
    const page = contexts.get(profile.userDataDir).pages()[0];
    await page.goto('http://site.teste/');
    const result = await page.evaluate(script);
    await browserLauncher.close(profile.id);
    return result;
  };
  const read = '({ cookie: document.cookie, ls: localStorage.k ?? null, w: innerWidth, h: innerHeight, ua: navigator.userAgent })';

  await visit(a, 'document.cookie = "login=a; max-age=9999"; localStorage.k = "a"');
  assert.deepEqual(await visit(a, read), { cookie: 'login=a', ls: 'a', w: 900, h: 600, ua: 'MeuUA/1.0' });

  const other = await visit(b, read);
  assert.equal(other.cookie, '');
  assert.equal(other.ls, null);

  const hit = seen.find((r) => r.url === 'http://site.teste/');
  assert.equal(hit.auth, 'maria:se:nha');
  assert.equal(hit.ua, 'MeuUA/1.0');
});

test('limite vale com pedidos simultâneos; fechar libera a vaga', async (t) => {
  const { api, profileManager, browserLauncher } = await startTestBackend(t, { maxConcurrentBrowsers: 2 });
  const ids = [];
  for (const name of ['1', '2', '3']) ids.push((await profileManager.createProfile(name)).id);

  const results = await Promise.all([ids[0], ids[0], ids[1], ids[2]].map((id) => api('POST', `/profiles/${id}/open`)));
  assert.equal(results.filter((r) => r.status === 200).length, 2);
  const codes = results.filter((r) => r.status !== 200).map((r) => r.body.error.code).sort();
  assert.ok(codes.includes('BROWSER_LIMIT_REACHED') || codes.includes('PROFILE_ALREADY_OPEN'));

  const open = ids.filter((id) => browserLauncher.isOpen(id));
  const closed = ids.find((id) => !browserLauncher.isOpen(id));
  assert.equal(open.length, 2);
  assert.equal((await api('POST', `/profiles/${closed}/open`)).body.error.code, 'BROWSER_LIMIT_REACHED');
  assert.equal((await api('DELETE', `/profiles/${open[0]}`)).body.error.code, 'PROFILE_OPEN');

  assert.equal((await api('POST', `/profiles/${open[0]}/close`)).status, 200);
  assert.equal((await api('POST', `/profiles/${open[0]}/close`)).body.error.code, 'PROFILE_NOT_OPEN');
  assert.equal((await api('POST', `/profiles/${closed}/open`)).status, 200);

  const all = await api('POST', '/browsers/close-all');
  assert.equal(all.body.closed.length, 2);
  assert.deepEqual(all.body.failed, []);
  assert.equal((await api('DELETE', `/profiles/${closed}`)).body.folderRemoved, true);
});

test('fechar durante a abertura não deixa navegador perdido', async (t) => {
  const { profileManager, browserLauncher } = await startTestBackend(t);
  const profile = await profileManager.createProfile('x');
  const opening = browserLauncher.open(profile);
  assert.equal(browserLauncher.getStatus(profile.id), 'opening');
  await Promise.all([opening, browserLauncher.close(profile.id)]);
  assert.equal(browserLauncher.getStatus(profile.id), 'closed');
});

test('fechar a última aba na mão libera a vaga', async (t) => {
  const contexts = captureContexts(t);
  const { profileManager, browserLauncher } = await startTestBackend(t);
  const profile = await profileManager.createProfile('x');
  await browserLauncher.open(profile);
  const context = contexts.get(profile.userDataDir);
  const closed = context.waitForEvent('close', { timeout: 10000 });
  await context.pages()[0].close();
  await closed;
  assert.equal(browserLauncher.isOpen(profile.id), false);
});

test('falha ao abrir libera a vaga', async (t) => {
  const { api, profileManager, browserLauncher } = await startTestBackend(t);
  const { id } = await profileManager.createProfile('x');
  t.mock.method(console, 'error', () => {});
  t.mock.method(chromium, 'launchPersistentContext', async () => { throw new Error('falhou'); });
  const res = await api('POST', `/profiles/${id}/open`);
  assert.equal(res.status, 500);
  assert.equal(res.body.error.code, 'BROWSER_LAUNCH_FAILED');
  assert.equal(browserLauncher.isOpen(id), false);
});
