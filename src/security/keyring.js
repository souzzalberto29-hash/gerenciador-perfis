import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { protect, unprotect } from './dpapi.js';

const KEY_BYTES = 32;
const onWindows = process.platform === 'win32';
/** Fora do Windows só rodam os testes: a chave fica no arquivo, protegida apenas pela permissão dele. */
const PROTECTION = onWindows ? 'dpapi' : 'none';

export class KeyUnavailableError extends AppError {
  constructor() {
    super('O Windows não conseguiu proteger a senha agora, e nada foi salvo. Tente de novo. Se continuar, reinicie o computador.',
      { status: 503, code: 'SECRET_KEY_UNAVAILABLE' });
  }
}

/** Grava até o disco confirmar. Recusa se o arquivo já existir. */
function writeDurable(file, content) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Põe o arquivo no lugar já completo, e só se não houver outro: nem uma queda de energia
 * deixa meia chave, nem dois programas abrindo juntos trocam a chave um do outro.
 * @returns {boolean} false = outro programa chegou antes
 */
function publish(file, content) {
  const temp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeDurable(temp, content);
    try {
      fs.linkSync(temp, file);
    } catch (error) {
      if (error.code === 'EEXIST') throw error;
      writeDurable(file, content); // disco sem hard link, como um pendrive em exFAT
    }
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    fs.rmSync(temp, { force: true });
  }
  const fd = fs.openSync(file, 'r+');
  try {
    fs.fsyncSync(fd); // o nome definitivo também precisa estar no disco antes de alguém usar a chave
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/** @returns {{ status: 'ok'|'missing'|'broken'|'unavailable', key: Buffer|null }} */
function load(file) {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'missing', key: null };
    return { status: error instanceof SyntaxError ? 'broken' : 'unavailable', key: null };
  }
  if (saved?.version !== 1 || saved.protection !== PROTECTION || typeof saved.key !== 'string') return { status: 'broken', key: null };
  const data = Buffer.from(saved.key, 'base64');
  const { key, notOurs } = onWindows ? unprotect(data) : { key: data, notOurs: false };
  if (key?.length === KEY_BYTES) return { status: 'ok', key };
  return { status: key || notOurs ? 'broken' : 'unavailable', key: null };
}

/**
 * A chave que criptografa os segredos do banco. Só é lida ou criada quando alguém precisa dela.
 * @param {string|null} file null = só na memória (banco em memória)
 */
export function createKeyring(file) {
  let current = null;

  const reload = () => {
    current = file ? load(file) : { status: 'missing', key: null };
    if (current.status === 'ok' && !onWindows) {
      logger.warn('Fora do Windows, a chave das senhas de proxy fica sem a proteção do sistema: quem copiar a pasta de dados consegue ler');
    }
    return current;
  };

  function create() {
    const key = randomBytes(KEY_BYTES);
    if (!file) {
      current = { status: 'ok', key };
      return;
    }
    const data = onWindows ? protect(key) : key;
    if (!data) throw new KeyUnavailableError();
    const content = `${JSON.stringify({ version: 1, protection: PROTECTION, key: data.toString('base64') })}\n`;
    if (publish(file, content)) logger.info('Chave das senhas de proxy criada', { file });
    reload(); // vale o que está no disco, seja desta cópia do programa ou de outra
  }

  return {
    /** Lê a chave se ainda não leu. Nunca cria nem altera nada. */
    get() {
      return current ?? reload();
    },
    /** Para gravar: devolve a chave, criando se não houver. Lança KeyUnavailableError. */
    ensure() {
      if (current?.status === 'ok') return current.key;
      try {
        reload(); // outro programa pode ter criado, ou o Windows pode ter voltado a responder
        if (current.status === 'broken') {
          // Guardada com outro nome, e não apagada: ela pode voltar a servir.
          const aside = `${file}.ilegivel-${new Date().toISOString().replace(/[:.]/g, '-')}`;
          fs.renameSync(file, aside);
          logger.warn('A chave das senhas de proxy não abre neste Windows. Ela foi guardada, e uma nova será criada', { file: aside });
          current = { status: 'missing', key: null };
        }
        if (current.status === 'missing') create();
      } catch (error) {
        if (error instanceof KeyUnavailableError) throw error;
        logger.error('Falha ao criar a chave das senhas de proxy', error);
        throw new KeyUnavailableError();
      }
      if (current.status !== 'ok') throw new KeyUnavailableError();
      return current.key;
    },
  };
}
