import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { protect, unprotect } from '../security/dpapi.js';
import { logger } from '../utils/logger.js';
import { ACCOUNT_FILES, readJson, writeJson } from './files.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const onWindows = process.platform === 'win32';

/** Impede trocar à mão a data em que a autorização chegou, o que esticaria o prazo sem internet. */
const seal = (token, authorization, receivedAt) => createHmac('sha256', token).update(`${receivedAt}.${authorization}`).digest();

/**
 * A sessão guardada neste PC. O código dela é protegido pelo DPAPI: só este usuário do Windows
 * o abre. A autorização fica legível, mas é assinada pelo servidor.
 */
export class SessionStore {
  #installationFile;
  #sessionFile;
  /** O código protegido só muda ao entrar, e protegê-lo de novo custa quase um segundo. */
  #protected = null;

  constructor(dir) {
    this.#installationFile = path.join(dir, ACCOUNT_FILES.installation);
    this.#sessionFile = path.join(dir, ACCOUNT_FILES.session);
  }

  /** Identifica esta instalação para o servidor. Não vem do hardware nem do Windows. */
  installation() {
    const saved = readJson(this.#installationFile)?.id;
    if (UUID.test(saved)) return saved;
    const id = randomUUID();
    writeJson(this.#installationFile, { id });
    return id;
  }

  /** @returns {{ token: string, authorization: string, receivedAt: number }|null} */
  load() {
    const saved = readJson(this.#sessionFile);
    if (typeof saved?.token !== 'string' || typeof saved.selo !== 'string') return null;
    const data = Buffer.from(saved.token, 'base64');
    const key = onWindows ? unprotect(data).key : data;
    if (!key) {
      logger.warn('A sessão guardada não abre neste Windows: é preciso entrar de novo');
      return null;
    }
    const token = key.toString();
    const expected = seal(token, saved.autorizacao, saved.recebida_em);
    const actual = Buffer.from(saved.selo, 'base64');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      logger.warn('A sessão guardada foi alterada fora do programa: é preciso entrar de novo');
      return null;
    }
    this.#protected = { token, data: saved.token };
    return { token, authorization: saved.autorizacao, receivedAt: saved.recebida_em };
  }

  save({ token, authorization, receivedAt }) {
    if (this.#protected?.token !== token) {
      const data = onWindows ? protect(Buffer.from(token)) : Buffer.from(token);
      if (!data) {
        // Continua valendo com o programa aberto; só não fica para a próxima vez.
        logger.warn('O Windows não protegeu a sessão, e ela não foi guardada');
        this.clear();
        return;
      }
      this.#protected = { token, data: data.toString('base64') };
    }
    writeJson(this.#sessionFile, {
      token: this.#protected.data,
      autorizacao: authorization,
      recebida_em: receivedAt,
      selo: seal(token, authorization, receivedAt).toString('base64'),
    });
  }

  clear() {
    this.#protected = null;
    fs.rmSync(this.#sessionFile, { force: true });
  }
}
