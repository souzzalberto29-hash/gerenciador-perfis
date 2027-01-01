import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { loadConfig } from '../src/config.js';
import { parseLookup } from '../src/proxy/ipLookup.js';
import { parseProxyLine } from '../src/proxy/proxyInput.js';
import { FAKE_LOOKUP, startFakeProxy } from './fakeProxies.js';
import { startTestBackend } from './helpers.js';

const startBackend = (t, overrides) => startTestBackend(t, { ipLookupUrl: FAKE_LOOKUP, proxyTimeoutMs: 5000, ...overrides });

test('cadastro: criar, alterar, apagar e recusar', async (t) => {
  const { api, proxyStore } = await startBackend(t);
  const created = await api('POST', '/proxies', {
    type: 'socks5', host: 'Gate.Site.com', port: '1080', username: 'maria', password: 'segredo', name: ' Casa ', tags: ['a', 'a'], rotation_url: 'https://x.com/r?k=segredo',
  });
  assert.equal(created.status, 201);
  const { id } = created.body;
  assert.equal(created.body.address, 'socks5://gate.site.com:1080');
  assert.deepEqual([created.body.name, created.body.tags, created.body.has_password, created.body.has_rotation_url], ['Casa', ['a'], true, true]);
  assert.equal((await api('POST', '/proxies', { proxy: 'socks5://gate.site.com:1080:maria:segredo' })).body.error.code, 'PROXY_DUPLICATE');

  // Senha e link não enviados são mantidos; vazio apaga.
  await api('PUT', `/proxies/${id}`, { name: 'Nova', port: 1081 });
  assert.equal(proxyStore.getText(id), 'socks5://gate.site.com:1081:maria:segredo');
  assert.equal(proxyStore.getRotationUrl(id), 'https://x.com/r?k=segredo');
  const cleared = (await api('PUT', `/proxies/${id}`, { username: '', rotation_url: '' })).body;
  assert.deepEqual([cleared.has_password, cleared.has_rotation_url, cleared.username], [false, false, null]);

  for (const bad of [undefined, {}, { proxy: 'ruim' }, { proxy: 5 }, { host: 'a', port: 0 }, { host: 'a b', port: 1 }, { host: 'a', port: 1, username: 'u' },
    { host: 'a', port: 1, username: 'a:b', password: 'c' }, { host: 'a', port: 1, type: 'ftp' }, { proxy: 'a:1', rotation_url: 'file:///c:/x' },
    { proxy: 'a:1', rotation_url: 'javascript:alert(1)' }, { proxy: 'a:1', rotation_url: 'http://u:p@x.com' }, { proxy: 'a:1', tags: 'x' }]) {
    assert.equal((await api('POST', '/proxies', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await api('PUT', `/proxies/${id}`, {})).status, 400);
  for (const [method, route] of [['GET', ''], ['PUT', ''], ['DELETE', ''], ['POST', '/test'], ['POST', '/copy'], ['POST', '/rotate']]) {
    assert.equal((await api(method, `/proxies/nada${route}`, method === 'PUT' ? { name: 'x' } : undefined)).status, 404, method + route);
  }
  assert.deepEqual((await api('DELETE', `/proxies/${id}`)).body, { id });
  assert.deepEqual((await api('GET', '/proxies')).body, []);
});

test('copiar: o texto vai inteiro para a área de transferência e a senha não passa pela API', async (t) => {
  const copies = [];
  const { api, dir } = await startBackend(t, { copyText: (text) => copies.push(text) });
  const add = async (body) => (await api('POST', '/proxies', body)).body.id;
  const socks = await add({ type: 'socks5', host: '1.2.3.4', port: 50101, username: 'maria', password: 's@g:r/do%' });
  const http = await add({ proxy: '5.6.7.8:80' });

  const { status, body } = await api('POST', `/proxies/${socks}/copy`);
  assert.deepEqual([status, body], [200, { id: socks }]);
  await api('POST', `/proxies/${http}/copy`);
  assert.deepEqual(copies, ['socks5://maria:s%40g%3Ar%2Fdo%25@1.2.3.4:50101', 'http://5.6.7.8:80']);
  // Colado aqui de volta, é o mesmo proxy.
  assert.deepEqual(parseProxyLine(copies[0]), { type: 'socks5', host: '1.2.3.4', port: 50101, username: 'maria', password: 's@g:r/do%' });
  assert.equal((await api('POST', '/proxies', { proxy: copies[0] })).body.error.code, 'PROXY_DUPLICATE');

  const foreign = await api('POST', `/proxies/${socks}/copy`, undefined, { origin: 'https://mau.com' });
  assert.deepEqual([foreign.status, copies.length], [403, 2]);
  const log = fs.readFileSync(path.join(dir, 'app.log'), 'utf8');
  assert.ok(log.includes('Proxy copiado') && !log.includes('s%40g') && !log.includes('s@g'));
});

test('copiar fora do aplicativo avisa em vez de fingir que copiou', async (t) => {
  const { api } = await startBackend(t);
  const { id } = (await api('POST', '/proxies', { proxy: '1.2.3.4:80:maria:segredo' })).body;
  const { status, body } = await api('POST', `/proxies/${id}/copy`);
  assert.equal(status, 404);
  assert.ok(!JSON.stringify(body).includes('segredo'));
});

test('perfis: o campo proxy continua valendo e proxy_id é a alternativa', async (t) => {
  const { api, proxyStore } = await startBackend(t);
  const text = '1.2.3.4:80:maria:segredo';
  const a = (await api('POST', '/profiles', { name: 'A', proxy: text })).body;
  const b = (await api('POST', '/profiles', { name: 'B', proxy_id: a.proxy_id })).body;
  const hidden = '1.2.3.4:80:maria:********';
  assert.deepEqual([a.proxy, b.proxy, proxyStore.getText(b.proxy_id)], [hidden, hidden, text]);
  assert.deepEqual(proxyStore.list()[0].profiles.map((p) => p.name), ['A', 'B']); // um proxy, dois perfis
  assert.equal((await api('DELETE', `/proxies/${a.proxy_id}`)).body.error.code, 'PROXY_IN_USE');

  // A lista esconde a senha; devolver o texto escondido não a estraga.
  const listed = (await api('GET', '/profiles')).body.find((p) => p.id === a.id);
  assert.equal(listed.proxy, hidden);
  assert.equal((await api('PUT', `/profiles/${a.id}`, { ...listed, notes: 'oi' })).body.proxy, hidden);
  assert.equal(proxyStore.getText(a.proxy_id), text);
  assert.equal((await api('POST', '/profiles', { name: 'C', proxy: listed.proxy })).status, 400);

  // Trocar o texto de um perfil não mexe no outro, mesmo devolvendo o proxy_id antigo junto.
  const changed = (await api('PUT', `/profiles/${a.id}`, { proxy: '5.6.7.8:90', proxy_id: a.proxy_id })).body;
  assert.equal(changed.proxy, '5.6.7.8:90');
  assert.notEqual(changed.proxy_id, a.proxy_id);
  assert.equal((await api('GET', `/profiles/${b.id}`)).body.proxy, hidden);
  assert.equal(proxyStore.getText(b.proxy_id), text);

  assert.equal((await api('PUT', `/profiles/${b.id}`, { proxy: '9.9.9.9:1', proxy_id: changed.proxy_id })).status, 400);
  assert.equal((await api('PUT', `/profiles/${b.id}`, { proxy_id: 'nada' })).status, 404);
  assert.equal((await api('PUT', `/profiles/${b.id}`, { proxy_id: null })).body.proxy, null);
  assert.equal((await api('PUT', `/profiles/${a.id}`, { proxy: null })).body.proxy_id, null);
  assert.equal(proxyStore.list().length, 2); // o recusado não ficou cadastrado
});

test('importação: linha a linha, sem duplicar e sem repetir a senha', async (t) => {
  const { api, proxyStore } = await startBackend(t);
  const text = ['1.2.3.4:80', '', 'socks5://1.2.3.4:1080:u:segredo', '1.2.3.4:80', 'http://maria:s%40segredo@gate.com:8080/', 'joao:p@segredo@gate.com:81',
    'ftp://1.2.3.4:80:u:segredo', '1.2.3.4:99999:u:segredo', '999.1.1.1:80:u:segredo', '1.2.3.4:80:segredo', 'segredo', '1.2.3.4:80:u:a:b'].join('\r\n');
  const { body } = await api('POST', '/proxies/import', { text, tags: ['lote'] });
  assert.deepEqual([body.created, body.duplicates, body.rejected], [5, 1, 5]);
  assert.deepEqual(body.lines.filter((l) => l.status === 'rejected').map((l) => l.line), [7, 8, 9, 10, 11]);
  assert.ok(body.lines.filter((l) => l.status === 'rejected').every((l) => l.reason));
  assert.ok(!JSON.stringify(body).includes('segredo'));
  assert.deepEqual(proxyStore.list().map((p) => proxyStore.getText(p.id)).sort(), [
    '1.2.3.4:80', '1.2.3.4:80:u:a:b', 'gate.com:8080:maria:s@segredo', 'gate.com:81:joao:p@segredo', 'socks5://1.2.3.4:1080:u:segredo',
  ].sort());
  assert.ok(proxyStore.list().every((p) => p.tags[0] === 'lote'));

  assert.equal((await api('POST', '/proxies/import', { text })).body.created, 0);
  await api('POST', '/proxies/import', { text: '7.7.7.7:1', default_type: 'socks5' });
  assert.equal(proxyStore.list()[0].type, 'socks5');
  for (const bad of [{}, { text: ' ' }, { text: 'a:1\n'.repeat(5001) }, { text: 'a:1', default_type: 'x' }]) {
    assert.equal((await api('POST', '/proxies/import', bad)).status, 400);
  }
  const many = Array.from({ length: 5000 }, (_, i) => `gate.fornecedor.com:7000:cliente-sessao-${i}:uma-senha-comprida-${i}`).join('\n');
  assert.equal((await api('POST', '/proxies/import', { text: many })).body.created, 5000); // passa do limite padrão de 100 kB
});

test('parseProxyLine: a barra final só sai quando não é da senha', () => {
  assert.equal(parseProxyLine('http://1.2.3.4:80/').port, 80);
  assert.equal(parseProxyLine('http://1.2.3.4:80:u:p/').password, 'p/');
  assert.equal(parseProxyLine('1.2.3.4:80:u:p@x').password, 'p@x');
});

for (const type of ['http', 'socks5']) {
  for (const auth of [{}, { username: 'maria', password: 'se:n@h/a%' }]) {
    test(`teste de proxy ${type} ${auth.username ? 'com' : 'sem'} senha`, async (t) => {
      const fake = await startFakeProxy(t, { type, ...auth });
      const { api, proxyStore } = await startBackend(t);
      const { id } = proxyStore.create({ proxy: fake.text });
      const { body } = await api('POST', `/proxies/${id}/test`);
      assert.deepEqual([body.last_test_ok, body.last_ip, body.last_country, body.last_timezone, body.last_test_error],
        [true, '203.0.113.1', 'BR', 'America/Sao_Paulo', null]);
      assert.ok(body.last_latency_ms > 0);

      if (!auth.username) return;
      await api('PUT', `/proxies/${id}`, { password: 'errada' });
      const wrong = (await api('POST', `/proxies/${id}/test`)).body;
      assert.equal(wrong.last_test_ok, false);
      assert.match(wrong.last_test_error, /usuário ou a senha/);
      assert.equal(wrong.last_ip, null); // mudou a conta: o resultado antigo não vale
    });
  }
}

test('teste: fora do ar, tempo limite, certificado e falha do serviço', async (t) => {
  t.mock.method(console, 'error', () => {});
  const fake = await startFakeProxy(t);
  const { api, proxyStore } = await startBackend(t, { proxyTimeoutMs: 400 });
  const run = async (id) => (await api('POST', `/proxies/${id}/test`)).body;

  assert.match((await run(proxyStore.create({ proxy: '127.0.0.1:9' }).id)).last_test_error, /recusou a conexão/);

  const { id } = proxyStore.create({ proxy: fake.text });
  assert.equal((await run(id)).last_test_ok, true);
  fake.hang = true;
  const slow = await run(id);
  assert.match(slow.last_test_error, /não respondeu em 0.4 segundos/);
  assert.equal(slow.last_ip, '203.0.113.1'); // o último sucesso continua visível
  fake.hang = false;

  // O proxy está bom: a falha do serviço não pode marcá-lo como ruim.
  const before = proxyStore.get(id);
  fake.status = 429;
  assert.equal((await run(id)).error.code, 'IP_LOOKUP_FAILED');
  fake.status = 200;
  fake.reply = { success: false, message: 'limite' };
  assert.equal((await run(id)).error.code, 'IP_LOOKUP_FAILED');
  assert.deepEqual(proxyStore.get(id), before);

  const secure = await startBackend(t, { ipLookupUrl: 'https://consulta.teste/', proxyPingUrl: 'https://site.teste/' });
  const other = secure.proxyStore.create({ proxy: fake.text });
  assert.match((await secure.api('POST', `/proxies/${other.id}/test`)).body.last_test_error, /no meio do caminho/);
});

test('no máximo 4 testes ao mesmo tempo; o mesmo proxy não repete', async (t) => {
  const fake = await startFakeProxy(t);
  const { api, proxyStore } = await startBackend(t);
  // Domínios diferentes que apontam para o mesmo proxy falso.
  const ids = Array.from({ length: 12 }, (_, i) => proxyStore.create({ host: '127.0.0.1', port: fake.port, username: `u${i}`, password: 'p' }).id);
  const results = await Promise.all([...ids, ids[0]].map((id) => api('POST', `/proxies/${id}/test`)));
  assert.equal(results.filter((r) => r.body.last_test_ok).length, 12);
  assert.equal(results.at(-1).body.error.code, 'PROXY_BUSY');
  assert.equal(fake.peak, 4);
});

test('alertas: país mudou e dois perfis no mesmo IP', async (t) => {
  const one = await startFakeProxy(t);
  const two = await startFakeProxy(t, { type: 'socks5' });
  const { api, profileManager, proxyStore } = await startBackend(t);
  const a = await profileManager.createProfile('A', one.text);
  const b = await profileManager.createProfile('B', two.text);
  const alerts = (id) => proxyStore.get(id).alerts.map((alert) => alert.type);

  await api('POST', `/proxies/${a.proxy_id}/test`);
  assert.deepEqual(alerts(a.proxy_id), []);
  await api('POST', `/proxies/${b.proxy_id}/test`);
  assert.deepEqual([alerts(a.proxy_id), alerts(b.proxy_id)], [['SHARED_IP'], ['SHARED_IP']]);
  assert.match(proxyStore.get(a.proxy_id).alerts[0].message, /2 perfis saem pelo IP 203.0.113.1: A, B/);

  two.reply = { ip: '203.0.113.2', country: 'US' };
  await api('POST', `/proxies/${b.proxy_id}/test`);
  assert.deepEqual([alerts(a.proxy_id), alerts(b.proxy_id)], [[], ['COUNTRY_CHANGED']]);
  await api('POST', `/proxies/${b.proxy_id}/test`);
  assert.deepEqual(alerts(b.proxy_id), []); // igual ao teste anterior

  profileManager.updateProfile(b.id, { proxy_id: a.proxy_id });
  assert.deepEqual(alerts(a.proxy_id), ['SHARED_IP']); // um proxy dividido também conta
});

test('rotação: bloqueada com o perfil aberto, e o link nunca aparece', async (t) => {
  t.mock.method(console, 'error', () => {});
  let calls = 0;
  let status = 200;
  let release;
  const provider = http.createServer((req, res) => {
    calls += 1;
    const reply = () => res.writeHead(status).end('novo ip token-secreto');
    if (req.url.includes('espera')) release = reply;
    else reply();
  }).listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  const link = `http://127.0.0.1:${provider.address().port}/girar?key=token-secreto`;

  const fake = await startFakeProxy(t);
  const { api, dir, profileManager, proxyStore } = await startBackend(t, { proxyTimeoutMs: 1500 });
  await api('PUT', '/settings', { shared_ip: 'warn' }); // dois perfis dividem o proxy de propósito
  const seen = [];
  const call = async (...args) => { const res = await api(...args); seen.push(res.body); return res; };
  const profile = await profileManager.createProfile('A', `${fake.text}:maria:senha-secreta`);
  await profileManager.createProfile('B', `${fake.text}:maria:senha-secreta`);
  const id = profile.proxy_id;
  const rotate = () => call('POST', `/proxies/${id}/rotate`);

  assert.equal((await rotate()).status, 400); // sem link
  await call('PUT', `/proxies/${id}`, { rotation_url: link });
  await call('POST', `/proxies/${id}/test`);
  assert.equal(proxyStore.get(id).alerts.length, 1);

  await api('POST', `/profiles/${profile.id}/open`);
  assert.equal((await rotate()).body.error.code, 'PROFILE_OPEN');
  // O navegador aberto continua no proxy antigo, mesmo que o perfil troque.
  profileManager.updateProfile(profile.id, { proxy: null });
  assert.equal((await rotate()).body.error.code, 'PROFILE_OPEN');
  profileManager.updateProfile(profile.id, { proxy_id: id });
  await api('POST', `/profiles/${profile.id}/close`);
  assert.equal(calls, 0);

  assert.equal((await rotate()).status, 200);
  assert.equal(calls, 1);
  assert.deepEqual(proxyStore.get(id).alerts, []); // o IP antigo não vale mais

  // Durante a rotação, nem abrir, nem testar, nem mudar.
  await call('PUT', `/proxies/${id}`, { rotation_url: `${link}&espera` });
  const rotating = rotate();
  while (!release) await new Promise((resolve) => { setTimeout(resolve, 10); });
  for (const [method, route, body] of [['POST', `/profiles/${profile.id}/open`], ['POST', `/proxies/${id}/test`], ['PUT', `/proxies/${id}`, { name: 'x' }], ['DELETE', `/proxies/${id}`]]) {
    assert.equal((await call(method, route, body)).body.error.code, 'PROXY_BUSY', route);
  }
  release();
  assert.equal((await rotating).status, 200);

  assert.match((await rotate()).body.error.message, /demorou demais/);
  await call('PUT', `/proxies/${id}`, { rotation_url: link });
  status = 500;
  assert.match((await rotate()).body.error.message, /erro 500/);
  await call('PUT', `/proxies/${id}`, { rotation_url: 'http://127.0.0.1:9/token-secreto' });
  assert.equal((await rotate()).body.error.code, 'ROTATION_FAILED');

  await call('GET', '/proxies');
  await call('GET', `/proxies/${id}`);
  await call('GET', '/profiles');
  t.mock.method(chromium, 'launchPersistentContext', async () => { throw new Error('falhou'); });
  await call('POST', `/profiles/${profile.id}/open`);
  const everything = JSON.stringify(seen) + fs.readFileSync(path.join(dir, 'app.log'), 'utf8');
  assert.ok(everything.includes('Proxy girado'));
  for (const secret of ['token-secreto', 'senha-secreta']) assert.ok(!everything.includes(secret), secret);
});

test('encerrar no meio de um teste não trava nem grava', async (t) => {
  const fake = await startFakeProxy(t);
  fake.hang = true;
  const { proxyStore, proxyService } = await startBackend(t);
  const { id } = proxyStore.create({ proxy: fake.text });
  const testing = assert.rejects(proxyService.test(id), { code: 'SHUTTING_DOWN' });
  while (!fake.hits) await new Promise((resolve) => { setTimeout(resolve, 10); });
  await proxyService.stop();
  await testing;
  assert.equal(proxyStore.get(id).last_test_at, null);
});

test('serviço de consulta: respostas entendidas e configuração', () => {
  const br = { ip: '1.2.3.4', country: 'BR', timezone: 'America/Sao_Paulo' };
  assert.deepEqual(parseLookup('{"ip":"1.2.3.4","country":"Brazil","country_code":"br","timezone":{"id":"America/Sao_Paulo"}}'), br);
  assert.deepEqual(parseLookup('{"query":"1.2.3.4","countryCode":"BR","timezone":"America/Sao_Paulo"}'), br);
  assert.deepEqual(parseLookup('{"ip":"2001:DB8::1","country":"Brazil","timezone":"Marte/X"}'), { ip: '2001:db8::1', country: null, timezone: null });
  for (const bad of ['', 'null', '[]', '<html>', '{"ip":"x"}', '{"ip":"1.2.3.4","success":false}']) {
    assert.throws(() => parseLookup(bad), { code: 'IP_LOOKUP_FAILED' }, bad);
  }
  assert.equal(loadConfig({ IP_LOOKUP_URL: 'https://api.country.is/' }).ipLookupUrl, 'https://api.country.is/');
  for (const bad of ['http://site.com/?key=segredo', 'segredo', 'ftp://127.0.0.1/']) {
    assert.throws(() => loadConfig({ IP_LOOKUP_URL: bad }), (e) => /IP_LOOKUP_URL/.test(e.message) && !/segredo/.test(e.message));
  }
});
