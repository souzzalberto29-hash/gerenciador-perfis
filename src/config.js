import { createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OFFICIAL_ACCOUNT } from './account/official.js';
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

/** Servidor de contas para desenvolvimento. Sem nada, vale o do produto; null = sem login. */
function readAccount(env) {
  if (!env.ACCOUNT_URL && !env.ACCOUNT_PUBLIC_KEY) return OFFICIAL_ACCOUNT;
  const url = URL.canParse(env.ACCOUNT_URL) ? new URL(env.ACCOUNT_URL) : null;
  // A senha passa por aqui: fora desta máquina, só com conexão segura.
  if (url?.protocol !== 'https:' && !(url?.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) {
    throw new Error('Configuração inválida: ACCOUNT_URL (esperado um endereço https://)');
  }
  const publicKey = (env.ACCOUNT_PUBLIC_KEY ?? '').replaceAll('\\n', '\n');
  try {
    createPublicKey(publicKey);
  } catch {
    throw new Error('Configuração inválida: ACCOUNT_PUBLIC_KEY (gere com npm run gerar-chave, no servidor)');
  }
  return { url: url.origin, publicKey };
}

const ENGINES = ['playwright', 'clearcote', 'chromium-manual'];

/**
 * Navegador dos perfis novos e, para desenvolvimento, o caminho de um já baixado.
 * Sem BROWSER_ENGINE, `name` não vem: a tela sugere o recomendado e a API usa o padrão.
 * Falha já ao ligar, e não só quando alguém abrir um perfil.
 */
function readEngine(env) {
  const name = env.BROWSER_ENGINE || undefined;
  if (name && !ENGINES.includes(name)) {
    throw new Error(`Configuração inválida: BROWSER_ENGINE="${name}" (esperado: ${ENGINES.join(', ')})`);
  }
  if (!env.BROWSER_ENGINE_PATH) {
    if (!name) return {};
    if (name === 'playwright') return { name };
    throw new Error(`Configuração inválida: BROWSER_ENGINE="${name}" precisa de BROWSER_ENGINE_PATH`);
  }
  const executablePath = path.resolve(PROJECT_ROOT, env.BROWSER_ENGINE_PATH);
  if (!fs.statSync(executablePath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Configuração inválida: BROWSER_ENGINE_PATH="${env.BROWSER_ENGINE_PATH}" não é um arquivo`);
  }
  return { name, executablePath, version: env.BROWSER_ENGINE_VERSION || undefined };
}

/** Monta a configuração a partir das variáveis de ambiente. */
export function loadConfig(env = process.env) {
  const dataDir = path.resolve(PROJECT_ROOT, env.DATA_DIR || 'data');
  return {
    // Só escuta na própria máquina: a API dá acesso a perfis logados e proxies.
    host: '127.0.0.1',
    port: readInt(env, 'PORT', 3777, 0, 65535),
    dbPath: path.join(dataDir, 'profiles.db'),
    enginesPath: path.join(dataDir, 'engines'),
    profilesPath: path.join(dataDir, 'profiles'),
    // Fora da pasta de dados: apagar uma não leva a outra. A tela de Backup pode trocar.
    backupPath: path.resolve(PROJECT_ROOT, env.BACKUP_DIR || path.join(os.homedir(), 'Backup do Ads Profiles')),
    logPath: path.join(PROJECT_ROOT, 'logs', 'app.log'),
    maxConcurrentBrowsers: readInt(env, 'MAX_OPEN_BROWSERS', 10, 1, 100),
    // Idioma que os navegadores informam aos sites.
    defaultLanguage: readLanguage(env, 'DEFAULT_LANGUAGE', 'pt-BR'),
    ipLookupUrl: readLookupUrl(env, 'IP_LOOKUP_URL'),
    headless: env.HEADLESS === 'true',
    browserChannel: env.BROWSER_CHANNEL || undefined,
    browserEngine: readEngine(env),
    account: readAccount(env),
    allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
  };
}
