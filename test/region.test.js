import assert from 'node:assert/strict';
import test from 'node:test';
import { LOCALES } from '../public/regionField.js';
import { assertRegion, LOCALE_BY_COUNTRY, localeForCountry, needsProxyRegion, normalizeLocale, resolveRegion } from '../src/core/region.js';
import { needsTest } from '../src/proxy/freshness.js';

const DE = { last_country: 'DE', last_timezone: 'Europe/Berlin' };
const profile = (timezoneId, locale, proxy_id = 'p') => ({ id: 'x', name: 'X', proxy_id, fingerprint_config: { userAgent: 'UA', timezoneId, locale } });
const region = (...args) => {
  const { timezoneId, locale } = resolveRegion(...args).fingerprint_config;
  return [timezoneId, locale];
};

test('manual vence; automático segue o proxy; cada campo decide sozinho', () => {
  assert.deepEqual(region(profile(null, null), { proxy: DE, language: 'pt-BR' }), ['Europe/Berlin', 'de-DE']);
  assert.deepEqual(region(profile('Asia/Tokyo', 'ja-JP'), { proxy: DE }), ['Asia/Tokyo', 'ja-JP']);
  assert.deepEqual(region(profile('Asia/Tokyo', null), { proxy: DE }), ['Asia/Tokyo', 'de-DE']);
  assert.deepEqual(region(profile(null, 'pt-br'), { proxy: DE }), ['Europe/Berlin', 'pt-BR']);
});

test('sem proxy: não força fuso e usa o idioma da configuração', () => {
  const ready = resolveRegion(profile(null, null, null), { language: 'fr-FR' });
  assert.ok(!('timezoneId' in ready.fingerprint_config));
  assert.equal(ready.fingerprint_config.locale, 'fr-FR');
  assert.deepEqual(region(profile('Asia/Tokyo', 'ja-JP', null), { language: 'fr-FR' }), ['Asia/Tokyo', 'ja-JP']);
});

test('função pura: não altera o perfil recebido e mantém os outros campos', () => {
  const original = profile(null, null);
  const copy = structuredClone(original);
  const ready = resolveRegion(original, { proxy: DE });
  assert.deepEqual(original, copy);
  assert.deepEqual([ready.id, ready.name, ready.fingerprint_config.userAgent], ['x', 'X', 'UA']);
});

test('perfil com proxy nunca cai no fuso do PC', () => {
  assert.throws(() => resolveRegion(profile(null, null), {}), /dados do proxy/);
  for (const last_timezone of [null, 'Marte/X', '+03:00']) {
    assert.throws(() => resolveRegion(profile(null, null), { proxy: { last_country: 'DE', last_timezone } }), /não informou o fuso/);
  }
});

test('idioma por país: vários idiomas, fora da tabela e valores válidos', () => {
  assert.deepEqual(['CH', 'BE', 'CA'].map(localeForCountry), ['de-CH', 'nl-BE', 'en-CA']);
  for (const country of ['AQ', null, undefined, '', 'constructor']) assert.equal(localeForCountry(country), 'en-US');
  for (const [country, locale] of Object.entries(LOCALE_BY_COUNTRY)) {
    assert.equal(normalizeLocale(locale), locale);
    assert.equal(new Intl.Locale(locale).region, country);
    assert.ok(LOCALES.includes(locale), `a tela não oferece ${locale}`);
  }
  assert.equal(new Set(LOCALES).size, LOCALES.length);
});

test('assertRegion aceita null, ausente e nomes reais; recusa o resto', () => {
  for (const ok of [undefined, null, {}, { timezoneId: null, locale: null }, { timezoneId: 'Europe/Berlin', locale: 'de-DE' }]) assertRegion(ok);
  for (const timezoneId of ['', 'Marte/X', '+03:00', 5, {}]) assert.throws(() => assertRegion({ timezoneId }), { code: 'VALIDATION_ERROR' });
  for (const locale of ['', 'pt_BR', 'zz-ZZ', 5, "de'+alert(1)+'"]) assert.throws(() => assertRegion({ locale }), { code: 'VALIDATION_ERROR' });
});

test('needsProxyRegion: só com proxy e algo no automático', () => {
  assert.deepEqual([profile(null, 'de-DE'), profile('Asia/Tokyo', undefined), profile('Asia/Tokyo', 'ja-JP'), profile(null, null, null)].map(needsProxyRegion),
    [true, true, false, false]);
});

test('needsTest: nunca, falhou, girado, mais de 24 horas e relógio mexido', () => {
  const now = Date.parse('2026-12-28T12:00:00.000Z');
  const hoursAgo = (hours) => new Date(now - hours * 3600000).toISOString();
  const check = (successHours, more) => needsTest({ last_test_ok: true, last_success_at: hoursAgo(successHours), rotation_requested_at: null, ...more }, now);
  assert.equal(needsTest({ last_test_ok: null, last_success_at: null, rotation_requested_at: null }, now), true);
  assert.deepEqual([check(1), check(24), check(24.01), check(-1)], [false, false, true, true]);
  assert.equal(check(1, { last_test_ok: false }), true);
  assert.deepEqual([check(2, { rotation_requested_at: hoursAgo(1) }), check(1, { rotation_requested_at: hoursAgo(2) })], [true, false]);
});
