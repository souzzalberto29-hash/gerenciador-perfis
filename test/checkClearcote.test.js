import assert from 'node:assert/strict';
import test from 'node:test';
import { describeUpdate, findUpdate } from '../scripts/check-clearcote.js';

const current = { version: '158.0.1.1', url: 'https://x/pre.27/clearcote-158.0.1.1-windows-x64.zip', sha256: 'aaa' };
const release = (tag, version, day, sha256, extra = {}) => ({
  tag_name: tag, draft: false, prerelease: false, published_at: `2026-12-${day}T10:00:00Z`,
  assets: [
    { name: `clearcote-${version}-windows-x64.zip.sha256`, browser_download_url: 'https://x/outro', size: 1 },
    { name: `clearcote-${version}-windows-x64.zip`, browser_download_url: `https://x/${tag}/clearcote-${version}-windows-x64.zip`, size: 9, digest: `sha256:${sha256}` },
  ],
  ...extra,
});
const ours = release('pre.27', '158.0.1.1', '26', 'aaa');

test('Clearcote: só avisa do que saiu depois, estável e com arquivo para Windows', () => {
  const next = release('pre.28', '159.0.1.1', '28', 'bbb');
  assert.equal(findUpdate([next, ours], current).version, '159.0.1.1');
  assert.equal(findUpdate([next], current).tag, 'pre.28'); // a nossa já saiu da lista
  for (const [name, list] of [
    ['nada novo', [ours]],
    ['nenhuma', []],
    ['mais antiga', [release('pre.26', '151.0.1.1', '04', 'ccc'), ours]],
    ['teste', [{ ...next, prerelease: true }, ours]],
    ['rascunho', [{ ...next, draft: true }, ours]],
    ['sem Windows', [{ ...next, assets: [] }, ours]],
    ['mesmo arquivo em outra publicação', [release('pre.28', '158.0.1.1', '28', 'aaa'), ours]],
  ]) assert.equal(findUpdate(list, current), null, name);
});

test('Clearcote: o aviso traz o que é preciso e alerta quando o número se repete', () => {
  const text = (version) => describeUpdate(findUpdate([release('pre.28', version, '28', 'bbb'), ours], current), current);
  assert.equal(text('159.0.1.1').title, 'Clearcote novo: 159.0.1.1 (pre.28)');
  assert.match(text('159.0.1.1').body, /bbb/);
  assert.doesNotMatch(text('159.0.1.1').body, /Atenção/);
  assert.match(text('158.0.1.1').body, /mesmo número/);
});
