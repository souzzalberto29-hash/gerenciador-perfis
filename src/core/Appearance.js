import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export const APPEARANCE_FILE = 'aparencia.json';
/** O primeiro é o padrão. As cores ficam em public/style.css. */
const THEMES = ['light', 'dark', 'system'];

/** Tema do programa. Vale para o computador, e não para a conta: a tela de entrar também usa. */
export class Appearance {
  #file;
  #values;
  #onChange;

  constructor(dataDir, onChange = () => {}) {
    this.#file = path.join(dataDir, APPEARANCE_FILE);
    this.#onChange = onChange;
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.#file, 'utf8')) ?? {};
    } catch (error) {
      if (error.code !== 'ENOENT') logger.error('Aparência ilegível: voltei ao padrão', error);
    }
    this.#values = { theme: THEMES.includes(saved.theme) ? saved.theme : THEMES[0] };
    onChange(this.get());
  }

  get() {
    return { ...this.#values };
  }

  set({ theme } = {}) {
    if (!THEMES.includes(theme)) throw new ValidationError(`theme deve ser um destes: ${THEMES.join(', ')}`);
    const next = { theme };
    const temporary = `${this.#file}.novo`;
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2));
    fs.renameSync(temporary, this.#file);
    this.#values = next;
    this.#onChange(this.get());
    return this.get();
  }
}
