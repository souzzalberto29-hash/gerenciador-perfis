import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export const SETTINGS_FILE = 'backup.json';
export const MAX_KEEP = 100;

/** Escolhas da tela de Backup. Ficam num arquivo ao lado do banco, e não dentro dele. */
export class BackupSettings {
  #file;
  #values;

  constructor(dataDir) {
    this.#file = path.join(dataDir, SETTINGS_FILE);
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.#file, 'utf8')) ?? {};
    } catch (error) {
      if (error.code !== 'ENOENT') logger.error('Configuração de backup ilegível: voltei ao padrão', error);
    }
    this.#values = {
      // Diz quais backups são desta instalação: só esses o programa apaga.
      source: typeof saved.source === 'string' ? saved.source : randomUUID(),
      destination: typeof saved.destination === 'string' ? saved.destination : null,
      keep: isKeep(saved.keep) ? saved.keep : 7,
      automatic: saved.automatic !== false,
      last_attempt_at: saved.last_attempt_at ?? null,
      last_success_at: saved.last_success_at ?? null,
      last_error: saved.last_error ?? null,
    };
  }

  get() {
    return { ...this.#values };
  }

  set(changes) {
    const next = { ...this.#values, ...changes };
    if (!isKeep(next.keep)) throw new ValidationError(`Guarde de 1 a ${MAX_KEEP} backups`);
    if (typeof next.automatic !== 'boolean') throw new ValidationError('automatic deve ser verdadeiro ou falso');
    const temporary = `${this.#file}.novo`;
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2));
    fs.renameSync(temporary, this.#file);
    this.#values = next;
  }
}

const isKeep = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_KEEP;
