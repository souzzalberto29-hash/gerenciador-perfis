/**
 * Abre um perfil e confere se o fingerprint salvo é o que os sites enxergam.
 *
 *   npm run check                 perfil temporário com o fingerprint padrão
 *   npm run check -- <id>         um perfil seu (precisa estar fechado)
 *   npm run check -- <id> --hidden   sem mostrar a janela
 *
 * Sai com código 1 se algum campo não bater.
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

async function main() {
  const { values, positionals } = parseArgs({
    options: { hidden: { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  loadEnvFile();
  const config = loadConfig();

  let tempDir;
  let profile;
  if (positionals[0]) {
    const db = openDatabase(config.dbPath);
    try {
      profile = new ProfileManager({ db, profilesDir: config.profilesPath }).getProfileById(positionals[0]);
    } finally {
      db.close();
    }
  } else {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'perfil-check-'));
    profile = { id: 'temporario', name: 'Temporário', proxy: null, userDataDir: tempDir, fingerprint_config: buildFingerprint() };
  }

  const launcher = new BrowserLauncher({
    headless: values.hidden, channel: config.browserChannel, language: config.defaultLanguage,
  });
  try {
    await launcher.open(profile);
    const results = await checkFingerprint(launcher.getContext(profile.id), {
      fingerprint: profile.fingerprint_config,
      language: config.defaultLanguage,
      hasProxy: Boolean(profile.proxy),
    });

    console.log(`\nPerfil: ${profile.name}\n`);
    for (const { field, expected, actual, ok } of results) {
      console.log(`${ok ? 'OK   ' : 'FALHA'} ${field}: ${actual}${ok ? '' : `\n        esperado: ${expected}`}`);
    }
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed} de ${results.length} campos corretos.`);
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
