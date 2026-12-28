import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Lê um inteiro do ambiente e falha cedo se o valor não fizer sentido. */
function readInt(env, key, fallback, min, max) {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Configuração inválida: ${key}="${raw}" (esperado inteiro entre ${min} e ${max})`);
  }
  return value;
}

/** Monta a configuração a partir das variáveis de ambiente. */
export function loadConfig(env = process.env) {
  const dataDir = path.resolve(PROJECT_ROOT, env.DATA_DIR || 'data');
  return {
    // Só escuta na própria máquina: a API dá acesso a perfis logados e proxies.
    host: '127.0.0.1',
    port: readInt(env, 'PORT', 3777, 0, 65535),
    dbPath: path.join(dataDir, 'profiles.db'),
    profilesDir: path.join(dataDir, 'profiles'),
    maxOpenBrowsers: readInt(env, 'MAX_OPEN_BROWSERS', 10, 1, 100),
    headless: env.HEADLESS === 'true',
    browserChannel: env.BROWSER_CHANNEL || undefined,
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
  };
}
