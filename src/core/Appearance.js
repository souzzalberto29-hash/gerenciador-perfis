import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export const APPEARANCE_FILE = 'aparencia.json';
/** O primeiro de cada lista é o padrão. As cores em si ficam em public/style.css. */
const CHOICES = {
  theme: ['light', 'dark', 'system'],
  accent: ['blue', 'purple', 'green', 'orange', 'pink', 'gray'],
};

/** Tema e cor de destaque. Valem para o computador, e não para a conta: a tela de entrar também usa. */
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
    this.#values = Object.fromEntries(Object.entries(CHOICES).map(([key, values]) => (
      [key, values.includes(saved[key]) ? saved[key] : values[0]]
    )));
    onChange(this.get());
  }

  get() {
    return { ...this.#values };
  }

  /** Aceita só o que mudou: { theme }, { accent } ou os dois. */
  set(changes) {
    const next = this.get();
    for (const [key, values] of Object.entries(CHOICES)) {
      if (changes?.[key] === undefined) continue;
      if (!values.includes(changes[key])) throw new ValidationError(`${key} deve ser um destes: ${values.join(', ')}`);
      next[key] = changes[key];
    }
    const temporary = `${this.#file}.novo`;
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2));
    fs.renameSync(temporary, this.#file);
    this.#values = next;
    this.#onChange(this.get());
    return this.get();
  }
}
