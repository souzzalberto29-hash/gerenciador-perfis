import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let filePath = fileURLToPath(new URL('../../logs/app.log', import.meta.url));
let fileFailed = false;

/** Error não vira JSON sozinho: guarda o stack e a causa original. */
function describeError(error) {
  const text = error.stack ?? String(error);
  return error.cause instanceof Error ? `${text}\nCausa: ${describeError(error.cause)}` : text;
}

function describe(details) {
  if (details === undefined) return '';
  return details instanceof Error ? `\n${describeError(details)}` : ` ${JSON.stringify(details)}`;
}

function write(level, message, details) {
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}${describe(details)}`;
  console[level](line);
  try {
    // Síncrono: são poucas linhas, e assim nada se perde quando o processo encerra.
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${line}\n`);
    fileFailed = false;
  } catch (error) {
    // Log que não grava (disco cheio, sem permissão) não pode derrubar o sistema.
    if (!fileFailed) console.error(`Não foi possível gravar em ${filePath}:`, error.message);
    fileFailed = true;
  }
}

/**
 * Log no console e em arquivo. "details" é opcional: um objeto simples ou um Error.
 * Nunca passe o perfil inteiro: o proxy contém a senha.
 */
export const logger = {
  debug: (message, details) => write('debug', message, details),
  info: (message, details) => write('info', message, details),
  warn: (message, details) => write('warn', message, details),
  error: (message, details) => write('error', message, details),
  /** Troca o arquivo de destino (padrão: logs/app.log). */
  setFile(newPath) {
    filePath = newPath;
    fileFailed = false;
  },
};
