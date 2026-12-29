/**
 * Abre um perfil e confere se os sites enxergam o que ele pede: idioma, fuso, tela e WebRTC.
 *
 *   npm run check                 perfil temporário com o fingerprint padrão
 *   npm run check -- <id>         um perfil seu (precisa estar fechado)
 *   npm run check -- <id> --hidden   sem mostrar a janela
 *
 * Sai com código 1 se algum campo não bater. Limitação conhecida aparece, mas não conta como falha.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, loadEnvFile } from '../src/config.js';
import { BrowserLauncher } from '../src/core/BrowserLauncher.js';
import { checkFingerprint } from '../src/core/checkFingerprint.js';
import { buildFingerprint } from '../src/core/fingerprint.js';
import { ProfileManager } from '../src/core/ProfileManager.js';
import { openDatabase } from '../src/db/database.js';
import { ProxyService } from '../src/proxy/ProxyService.js';
import { ProxyStore } from '../src/proxy/ProxyStore.js';

async function main() {
  const { values, positionals } = parseArgs({
    options: { hidden: { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  loadEnvFile();
  const config = loadConfig();

  const launcher = new BrowserLauncher({
    headless: values.hidden, channel: config.browserChannel, language: config.defaultLanguage,
  });

  let tempDir;
  let profile;
  if (positionals[0]) {
    const db = openDatabase(config.dbPath);
    try {
      // Mesmo caminho do programa: testa o proxy se preciso e decide fuso e idioma.
      const proxyStore = new ProxyStore(db);
      const profileManager = new ProfileManager({ db, profilesDir: config.profilesPath, proxyStore });
      const proxyService = new ProxyService({
        store: proxyStore, browserLauncher: launcher, lookupUrl: config.ipLookupUrl,
        timeoutMs: config.proxyTimeoutMs, language: config.defaultLanguage,
      });
      profile = await proxyService.prepareOpen(() => profileManager.getProfileById(positionals[0]));
    } finally {
      db.close();
    }
  } else {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'perfil-check-'));
    profile = { id: 'temporario', name: 'Temporário', proxy: null, userDataDir: tempDir, fingerprint_config: buildFingerprint() };
  }

  try {
    await launcher.open(profile);
    const results = await checkFingerprint(launcher.getContext(profile.id), {
      fingerprint: profile.fingerprint_config,
      language: config.defaultLanguage,
      hasProxy: Boolean(profile.proxy),
    });

    console.log(`\nPerfil: ${profile.name}\n`);
    for (const { field, expected, actual, ok, known, note } of results) {
      const label = known ? 'LIMITAÇÃO CONHECIDA' : ok ? 'OK   ' : 'FALHA';
      console.log(`${label} ${field}: ${actual}${note ? ` (${note})` : ''}${ok ? '' : `\n        esperado: ${expected}`}`);
    }
    const failed = results.filter((r) => !r.ok && !r.known).length;
    const known = results.filter((r) => r.known).length;
    const count = results.length - failed - known;
    console.log(`\n${count} de ${results.length} corretos, ${failed} com falha, ${known} com limitação conhecida.`);
    if (!profile.proxy) console.log('WebRTC não conferido: este perfil não tem proxy.');
    if (failed) process.exitCode = 1;
  } finally {
    await launcher.closeAll();
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

main().catch((error) => {
  console.error(`Não deu para conferir: ${error.message}`);
  process.exitCode = 1;
});
