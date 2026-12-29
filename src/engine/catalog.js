import { ConflictError } from '../utils/errors.js';
import { createEngine } from './index.js';
import { DEFAULT_ENGINE, FINGERPRINT_ENGINE } from './names.js';

/**
 * Entrega o motor que cada perfil escolheu. `configured` vem do .env: o caminho do
 * fingerprint-chromium dispensa o download, e "chromium-manual" fica no lugar do padrão.
 */
export function createEngineCatalog({ configured = {}, installer, language, headless, channel }) {
  const replacesDefault = configured.name === 'chromium-manual';
  const standard = createEngine({ ...(replacesDefault ? configured : {}), language, headless, channel });
  const localPath = replacesDefault ? undefined : configured.executablePath;

  return {
    /** Navegador de um perfil novo que não escolheu nenhum. */
    defaultEngine: configured.name === FINGERPRINT_ENGINE ? FINGERPRINT_ENGINE : DEFAULT_ENGINE,

    async get(name) {
      if (name === DEFAULT_ENGINE) return standard;
      const executablePath = localPath ?? await installer.executablePath();
      if (!executablePath) {
        throw new ConflictError(
          'O navegador deste perfil ainda não foi baixado. Edite o perfil e clique em "Baixar navegador".',
          'ENGINE_NOT_INSTALLED',
        );
      }
      return createEngine({ name, executablePath, version: localPath ? configured.version : installer.version, language });
    },

    async status() {
      const status = await installer.status();
      return { ...status, installed: status.installed || Boolean(localPath), default_engine: this.defaultEngine };
    },

    async download() {
      if (!localPath) await installer.start();
      return this.status();
    },
  };
}
