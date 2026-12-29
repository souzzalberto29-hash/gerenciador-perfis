/**
 * O login volta mesmo? Com navegador de verdade, depois de apagar o perfil de vez.
 * O padrão roda sempre (com janela se HEADED=1); o fingerprint-chromium só com HEADED=1 e MOTOR_PATH.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createEngine } from '../src/engine/index.js';
import { setup } from './backupHelpers.js';

const HEADED = process.env.HEADED === '1';
const PAGE = `<!doctype html><title>login</title><script>
const db = () => new Promise((ok, no) => {
  const r = indexedDB.open('d', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('s');
  r.onerror = no;
  r.onsuccess = () => {
    const t = r.result.transaction('s', 'readwrite');
    const g = t.objectStore('s').get('k');
    t.objectStore('s').put('guardado', 'k');
    t.oncomplete = () => { r.result.close(); ok(g.result ?? null); };
  };
});
(async () => {
  const seen = { local: localStorage.getItem('k'), indexed: await db(), worker: !!(await navigator.serviceWorker.getRegistration()) };
  localStorage.setItem('k', 'guardado');
  await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  await (await caches.open('c')).put('/x', new Response('y'));
  return seen;
})().catch((e) => ({ error: String(e) })).then((seen) => fetch('/report', { method: 'POST', body: JSON.stringify(seen) }));
</script>`;

/** Site com login por cookie HttpOnly, como os de verdade. */
async function startSite(t) {
  let cookie = '';
  let report;
  const server = http.createServer(async (req, res) => {
    if (req.url === '/') {
      cookie = req.headers.cookie ?? '';
      return res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'login=maria; Max-Age=864000; HttpOnly; Path=/' }).end(PAGE);
    }
    if (req.url === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end('self.addEventListener("fetch", () => {});');
    if (req.url !== '/report') return res.writeHead(404).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    res.writeHead(204).end();
    report?.({ ...JSON.parse(body), cookie });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  return {
    async visit(engine, profile, whileOpen = async () => {}) {
      const { promise, resolve } = Promise.withResolvers();
      report = resolve;
      const session = await engine.launch(profile, { url });
      const timer = setTimeout(resolve, 45000, { error: 'a página não respondeu' });
      try {
        if (session.context) await session.context.pages()[0].goto(url);
        const seen = await promise;
        await whileOpen();
        return seen;
      } finally {
        clearTimeout(timer);
        await session.close();
      }
    },
  };
}

const engines = [
  { options: { name: 'playwright', headless: !HEADED } },
  { options: { name: 'fingerprint-chromium', executablePath: process.env.MOTOR_PATH }, skip: !HEADED || !process.env.MOTOR_PATH },
];

for (const { options, skip } of engines) {
  test(`${options.name}: o login volta depois de apagar de vez e restaurar`, { skip }, async (t) => {
    const { service, run, restore, profileManager } = await setup(t);
    const engine = createEngine({ ...options, language: 'pt-BR' });
    const site = await startSite(t);
    const profile = await profileManager.createProfile('Loja', null, { engine: options.name });

    const first = await site.visit(engine, profile, async () => {
      // Aberto por fora do programa: quem avisa é o arquivo que o navegador mantém preso.
      if (!HEADED) return;
      const partial = await run();
      assert.deepEqual(partial.left_out.map((p) => p.reason), ['estava aberto']);
    });
    assert.deepEqual(first, { local: null, indexed: null, worker: false, cookie: '' });

    const backup = await run();
    assert.deepEqual(backup.left_out, []);
    t.diagnostic(`cópia do perfil: ${(backup.bytes / 1048576).toFixed(1)} MB`);
    profileManager.trashProfile(profile.id);
    assert.equal((await profileManager.deleteProfile(profile.id)).folderRemoved, true);

    assert.equal((await restore(backup.id, { profileId: profile.id })).restored.length, 1);
    const back = await site.visit(engine, profileManager.getProfileById(profile.id));
    assert.deepEqual(back, { local: 'guardado', indexed: 'guardado', worker: true, cookie: 'login=maria' });
    assert.equal((await service.status()).last_error, null);
  });
}
