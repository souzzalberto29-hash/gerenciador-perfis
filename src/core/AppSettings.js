import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export const APP_SETTINGS_FILE = 'opcoes.json';
/** O que fazer quando o proxy do perfil sai pelo mesmo IP de outro: avisar ou não abrir. */
const SHARED_IP = ['warn', 'block'];
const DEFAULT_SHARED_IP = 'block';

/** Escolhas da conta. Ficam num arquivo ao lado do banco, como as do backup. */
export class AppSettings {
  #file;
  #values;

  constructor(dataDir) {
    this.#file = path.join(dataDir, APP_SETTINGS_FILE);
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.#file, 'utf8')) ?? {};
    } catch (error) {
      if (error.code !== 'ENOENT') logger.error('Opções ilegíveis: voltei ao padrão', error);
    }
    this.#values = { shared_ip: SHARED_IP.includes(saved.shared_ip) ? saved.shared_ip : DEFAULT_SHARED_IP };
  }

  get() {
    return { ...this.#values };
  }

  set({ shared_ip: sharedIp } = {}) {
    if (!SHARED_IP.includes(sharedIp)) throw new ValidationError(`shared_ip deve ser ${SHARED_IP.join(' ou ')}`);
    const next = { shared_ip: sharedIp };
    const temporary = `${this.#file}.novo`;
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2));
    fs.renameSync(temporary, this.#file);
    this.#values = next;
    return this.get();
  }
}
