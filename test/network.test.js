import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import test from 'node:test';
import { checkFingerprint, webRtcBypassesProxy } from '../src/core/checkFingerprint.js';
import { startTestBackend } from './helpers.js';

/** Servidor SOCKS5 mínimo. Responde uma página para qualquer site pedido. */
async function startSocks5(t, { username, password } = {}) {
  const hosts = [];
  const server = net.createServer(async (socket) => {
    socket.on('error', () => {});
    const next = async () => (await once(socket, 'data'))[0];
    try {
      await next();
      if (username) {
        socket.write(Buffer.from([5, 2]));
        const auth = await next();
        const userEnd = 2 + auth[1];
        const ok = auth.toString('utf8', 2, userEnd) === username && auth.toString('utf8', userEnd + 1) === password;
        socket.write(Buffer.from([1, ok ? 0 : 1]));
        if (!ok) return socket.end();
      } else socket.write(Buffer.from([5, 0]));

      const request = await next();
      // Tipo 3 = veio o nome do site: quem resolve o DNS é o proxy, não esta máquina.
      hosts.push(request[3] === 3 ? request.toString('utf8', 5, 5 + request[4]) : 'resolvido-localmente');
      socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      await next();
      socket.end('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 17\r\nConnection: close\r\n\r\n<title>ok</title>');
    } catch { socket.destroy(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { hosts, address: `127.0.0.1:${server.address().port}` };
}

for (const auth of [undefined, { username: 'maria', password: 'se:n@h/a%' }]) {
  test(`SOCKS5 ${auth ? 'com' : 'sem'} senha`, async (t) => {
    const socks = await startSocks5(t, auth);
    const { profileManager, browserLauncher } = await startTestBackend(t);
    const credentials = auth ? `:${auth.username}:${auth.password}` : '';
    const profile = await profileManager.createProfile('S', `socks5://${socks.address}${credentials}`);
    await browserLauncher.open(profile);
    const page = browserLauncher.getContext(profile.id).pages()[0];
    await page.goto('http://site.teste/');
    assert.equal(await page.title(), 'ok');
    await page.goto('https://seguro.teste/').catch(() => {}); // sem certificado: só importa o caminho
    assert.ok(socks.hosts.includes('site.teste'));
    assert.ok(socks.hosts.includes('seguro.teste'));
    assert.ok(!socks.hosts.includes('resolvido-localmente'));
  });
}

// Com janela e sem janela são navegadores diferentes: a trava precisa valer nos dois.
for (const headless of [true, false]) {
  const skip = !headless && process.env.HEADED !== '1';
  test(`WebRTC não sai por fora do proxy (${headless ? 'sem' : 'com'} janela)`, { skip }, async (t) => {
    const { profileManager, browserLauncher } = await startTestBackend(t, { headless });
    const leaks = async (proxy) => {
      const profile = await profileManager.createProfile('W', proxy);
      await browserLauncher.open(profile);
      return webRtcBypassesProxy(browserLauncher.getContext(profile.id).pages()[0]);
    };
    // Sem proxy os pacotes chegam: prova que o teste enxerga o vazamento.
    const [direct, http, socks] = await Promise.all([leaks(null), leaks('127.0.0.1:9'), leaks('socks5://127.0.0.1:9')]);
    assert.deepEqual({ direct, http, socks }, { direct: true, http: false, socks: false });
  });
}

test('checkFingerprint confere idioma, fuso e tela, e mostra o webdriver', async (t) => {
  const { profileManager, browserLauncher } = await startTestBackend(t, { defaultLanguage: 'fr-FR' });
  const check = async (fingerprint_config, options = {}) => {
    const profile = await profileManager.createProfile('F', null, { fingerprint_config });
    await browserLauncher.open(profile);
    const results = await checkFingerprint(browserLauncher.getContext(profile.id), {
      fingerprint: profile.fingerprint_config, language: 'fr-FR', hasProxy: false, ...options,
    });
    await browserLauncher.close(profile.id);
    return Object.fromEntries(results.map((r) => [r.field, r]));
  };

  const chosen = { viewport: { width: 800, height: 600 }, timezoneId: 'Asia/Kolkata' };
  const fixed = await check(chosen);
  assert.deepEqual(Object.keys(fixed), ['locale', 'timezoneId', 'viewport', 'janela cabe na tela', 'webdriver']);
  for (const field of ['locale', 'timezoneId', 'viewport']) assert.equal(fixed[field].ok, true, `${field}: ${fixed[field].actual}`);
  assert.equal(fixed.locale.actual, 'fr-FR');
  // Limitação conhecida: aparece como não resolvida, sem se passar por acerto.
  assert.deepEqual([fixed.webdriver.actual, fixed.webdriver.ok, fixed.webdriver.known], [true, false, true]);

  // O verificador acusa o que não foi aplicado.
  const wrong = await check(chosen, { fingerprint: { locale: 'en-US', timezoneId: 'Asia/Tokyo', viewport: { width: 900, height: 600 } } });
  for (const field of ['locale', 'timezoneId', 'viewport']) assert.equal(wrong[field].ok, false, field);

  // Automático com proxy: mostra o valor, sem fingir que comparou. E o WebRTC entra na conta.
  const proxied = await check({ locale: 'en-US' }, { fingerprint: { locale: null, timezoneId: null, viewport: null }, hasProxy: true });
  assert.equal(proxied.locale.actual, 'en-US');
  for (const field of ['locale', 'timezoneId', 'viewport']) assert.ok(proxied[field].note, field);
  assert.equal(proxied['WebRTC fora do proxy'].ok, false); // este navegador abriu sem a trava
});
