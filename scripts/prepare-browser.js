/** Baixa para build/browsers o Chromium que vai dentro do instalador. */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const target = fileURLToPath(new URL('../build/browsers', import.meta.url));
const cli = fileURLToPath(new URL('../node_modules/playwright/cli.js', import.meta.url));

// Pasta gerada: recomeça limpa para não levar um Chromium antigo junto.
fs.rmSync(target, { recursive: true, force: true });
const { status } = spawnSync(process.execPath, [cli, 'install', 'chromium', '--no-shell'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: target },
});
process.exit(status ?? 1);
