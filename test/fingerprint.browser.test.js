import assert from 'node:assert/strict';
import test from 'node:test';
import { checkFingerprint } from '../src/core/checkFingerprint.js';
import { startTestBackend } from './helpers.js';

const byField = (results) => Object.fromEntries(results.map((r) => [r.field, r]));

// Sem janela não há moldura, e o problema de tamanho não aparece: só roda com HEADED=1.
const skip = process.env.HEADED !== '1';
test('padrão novo: a janela cabe na tela e tudo é o real desta máquina', { skip }, async (t) => {
  const { profileManager, browserLauncher } = await startTestBackend(t, { headless: false, defaultLanguage: 'fr-FR' });
  const open = async (fingerprint_config) => {
    const profile = await profileManager.createProfile('F', null, { fingerprint_config });
    await browserLauncher.open(profile);
    const context = browserLauncher.getContext(profile.id);
    const results = byField(await checkFingerprint(context, { fingerprint: profile.fingerprint_config, language: 'fr-FR', hasProxy: false }));
    const emulated = await context.pages()[0].evaluate(() => outerWidth > screen.width || outerHeight > screen.height);
    await browserLauncher.close(profile.id);
    return { results, emulated };
  };

  const auto = await open({});
  assert.equal(auto.emulated, false);
  for (const field of ['locale', 'timezoneId', 'viewport', 'janela cabe na tela']) {
    assert.equal(auto.results[field].ok, true, `${field}: ${auto.results[field].actual}`);
  }
  assert.equal(auto.results.timezoneId.actual, Intl.DateTimeFormat().resolvedOptions().timeZone);

  // Com tela fixa a janela fica maior que a tela, e o verificador precisa acusar.
  const fixed = await open({ viewport: { width: 1366, height: 768 } });
  assert.equal(fixed.results.viewport.ok, true);
  assert.equal(fixed.results['janela cabe na tela'].ok, false);
  assert.ok(!fixed.results['janela cabe na tela'].known);
});
