import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { freePort, pickSites, readFacts, renderReport, SITES, visitNative } from '../src/engine/lab/external.js';

const site = (id) => SITES.find((s) => s.id === id);

test('escolha de sites', () => {
  assert.equal(pickSites().length, SITES.length);
  assert.deepEqual(pickSites(['creepjs', 'sannysoft']).map((s) => s.id), ['creepjs', 'sannysoft']);
  assert.throws(() => pickSites(['outro']), /Site desconhecido: outro/);
});

test('resumo: lê os textos como os sites escrevem, e diz quando não achou', () => {
  const read = (id, text) => readFacts(site(id), text).map(({ value }) => value);
  assert.deepEqual(read('browserleaks-webgl', 'Unmasked Vendor\t\n!\nGoogle\nUnmasked Renderer\t\n!\nANGLE (Intel, X)\nMax Vertex Uniform Vectors\t4096'), ['ANGLE (Intel, X)', '4096']);
  assert.deepEqual(read('browserleaks-webrtc', 'WebRTC Leak Test\nCanvas Fingerprint\nWebRTC Leak Test\t\n✔\nNo Leak'), ['No Leak']);
  assert.deepEqual(read('sannysoft', 'WebDriver\n(New)\tmissing (passed)'), ['missing (passed)', null]);
  assert.deepEqual(
    read('fingerprint', 'Bot\t\nNot detected\nVPN\t\nDetected\nbrowser_name: "Chrome"').slice(0, 6),
    ['Chrome', null, null, 'Not detected', null, 'Detected'],
  );
});

test('relatório: o texto dos sites não vira código', () => {
  const html = renderReport({
    title: '<b>', details: [['Perfil', '<img>']], lab: { total: 2, passed: 1, failed: [{ id: 'regra', detail: '<i>' }] },
    results: [{ site: SITES[0], text: '<script>alert(1)</script>', facts: [{ label: 'a', value: null }] }, { site: SITES[1], error: 'caiu' }],
  });
  assert.ok(!/<script>|<img>|<i>/.test(html));
  assert.match(html, /1 de 2 regras/);
  assert.match(html, /Não mediu: caiu/);
});

test('cada site abre sem automação ligada, e um que falha não impede os outros', async (t) => {
  const server = http.createServer((req, res) => res.setHeader('content-type', 'text/html').end('<body><script>document.body.innerText = "webdriver " + navigator.webdriver</script>'))
    .listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = await freePort();
  const browser = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
  t.after(async () => { await browser.close(); server.closeAllConnections(); server.close(); });
  const fake = (id, url) => ({ id, name: id, url, wait: 1, facts: [{ label: 'x', pattern: /webdriver (\w+)/ }] });
  const results = await visitNative({ port, sites: [fake('a', `http://127.0.0.1:${server.address().port}/?a=1&b=2`), fake('b', 'http://127.0.0.1:9/')] });
  assert.match(results[0].facts[0].value, /true|false/);
  assert.ok(results[0].image.length > 100);
  assert.equal(results[1].error, 'A página não abriu');
  assert.ok(browser.isConnected());
});
