import { ConflictError } from '../utils/errors.js';

/**
 * Quem pode mexer na pasta de um perfil. Abrir tem prioridade: cancela a cópia e espera ela
 * largar os arquivos. Restaurar não pode ser interrompido, então quem espera é a abertura.
 * As verificações e as marcas são feitas sem "await" no meio: ninguém passa entre uma e outra.
 */
export class ProfileLocks {
  #isOpen;
  /** id -> { controller, finished } */
  #copying = new Map();
  #restoring = new Set();

  constructor(isOpen) {
    this.#isOpen = isOpen;
  }

  /** Devolve null se o perfil está em uso. Chame release() no fim, sempre. */
  startCopy(id) {
    if (this.#isOpen(id) || this.#restoring.has(id)) return null;
    const controller = new AbortController();
    const { promise: finished, resolve } = Promise.withResolvers();
    this.#copying.set(id, { controller, finished });
    return {
      signal: controller.signal,
      release: () => {
        this.#copying.delete(id);
        resolve();
      },
    };
  }

  startRestore(id) {
    if (this.#isOpen(id)) throw new ConflictError('Feche o perfil antes de restaurar', 'PROFILE_OPEN');
    if (this.#copying.has(id)) throw new ConflictError('Este perfil está sendo copiado. Espere terminar.', 'PROFILE_BUSY');
    this.assertNotRestoring(id);
    this.#restoring.add(id);
    return () => this.#restoring.delete(id);
  }

  assertNotRestoring(id) {
    if (this.#restoring.has(id)) throw new ConflictError('Este perfil está sendo restaurado. Espere terminar.', 'PROFILE_RESTORING');
  }

  /** Chamado com a vaga do navegador já reservada: a partir daqui nenhuma cópia nova começa. */
  async beforeOpen(id) {
    this.assertNotRestoring(id);
    const copy = this.#copying.get(id);
    copy?.controller.abort();
    await copy?.finished;
  }
}
