import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isValidLookupUrl } from './proxy/ipLookup.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Carrega o .env da raiz do projeto, se existir. */
export function loadEnvFile() {
  const envFile = path.join(PROJECT_ROOT, '.env');
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
}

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

/** Idioma no formato "pt-BR", "en-US"... */
function readLanguage(env, key, fallback) {
  const raw = env[key] || fallback;
  try {
    return new Intl.Locale(raw).toString();
  } catch {
    throw new Error(`Configuração inválida: ${key}="${raw}" (esperado algo como pt-BR ou en-US)`);
  }
}

/** Serviço que diz IP, país e fuso. Vazio = o padrão do ipLookup.js. */
function readLookupUrl(env, key) {
  const raw = env[key];
  if (!raw) return undefined;
  // Não repete o valor: o endereço pode ter uma chave de acesso.
  if (!isValidLookupUrl(raw)) throw new Error(`Configuração inválida: ${key} (esperado um endereço https://)`);
  return raw;
}

/** Monta a configuração a partir das variáveis de ambiente. */
export function loadConfig(env = process.env) {
  const dataDir = path.resolve(PROJECT_ROOT, env.DATA_DIR || 'data');
  return {
    // Só escuta na própria máquina: a API dá acesso a perfis logados e proxies.
    host: '127.0.0.1',
    port: readInt(env, 'PORT', 3777, 0, 65535),
    dbPath: path.join(dataDir, 'profiles.db'),
    profilesPath: path.join(dataDir, 'profiles'),
    logPath: path.join(PROJECT_ROOT, 'logs', 'app.log'),
    maxConcurrentBrowsers: readInt(env, 'MAX_OPEN_BROWSERS', 10, 1, 100),
    // Idioma que os navegadores informam aos sites.
    defaultLanguage: readLanguage(env, 'DEFAULT_LANGUAGE', 'pt-BR'),
    ipLookupUrl: readLookupUrl(env, 'IP_LOOKUP_URL'),
    headless: env.HEADLESS === 'true',
    browserChannel: env.BROWSER_CHANNEL || undefined,
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
  };
}
