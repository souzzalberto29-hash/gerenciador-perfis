import { ConflictError } from '../utils/errors.js';
import { createEngine } from './index.js';
import { DEFAULT_ENGINE, FINGERPRINT_ENGINE } from './names.js';
import { isOutdated, readEngineVersion, readProgramVersion } from './version.js';

/**
 * Entrega o motor que cada perfil escolheu. `configured` vem do .env: o caminho do
 * Clearcote dispensa o download, e "chromium-manual" fica no lugar do padrão.
 */
export function createEngineCatalog({
  configured = {}, installer, gpuCheck, language, headless, channel, platform = process.platform, programVersion = readProgramVersion(),
}) {
  const replacesDefault = configured.name === 'chromium-manual';
  const standard = createEngine({ ...(replacesDefault ? configured : {}), language, headless, channel });
  const localPath = replacesDefault ? undefined : configured.executablePath;

  const available = platform === 'win32' || Boolean(localPath);

  /** O Clearcote para usar agora, ou null se ainda não foi baixado. */
  const findEngine = async () => (localPath ? { executablePath: localPath, version: configured.version } : installer.installed());

  return {
    /**
     * Navegador de um perfil criado sem dizer qual: POST /profiles sem "engine" e importação de
     * arquivo antigo. Continua o padrão, porque o recomendado não aceita automação e quem já usa
     * a API depende dela. A tela não passa por aqui: ela sempre envia a escolha.
     */
    defaultEngine: configured.name === FINGERPRINT_ENGINE ? FINGERPRINT_ENGINE : DEFAULT_ENGINE,

    /** O que a tela sugere num perfil novo. null = usar o defaultEngine: BROWSER_ENGINE manda, e fora do Windows não há. */
    recommendedEngine: !configured.name && platform === 'win32' ? FINGERPRINT_ENGINE : null,

    async get(name) {
      if (name === DEFAULT_ENGINE) return standard;
      const found = await findEngine();
      if (!found) {
        if (!available) throw new ConflictError('O navegador deste perfil só funciona no Windows', 'ENGINE_UNSUPPORTED');
        throw new ConflictError(
          'O navegador deste perfil ainda não foi baixado. Clique em "Abrir" no perfil para baixar.',
          'ENGINE_NOT_INSTALLED',
        );
      }
      return createEngine({ name, ...found, language });
    },

    /** Confere em segundo plano se o navegador desenha pela placa declarada. Só mede na primeira vez neste PC. */
    async checkGpu(maker, { adapters = {} }) {
      const found = await findEngine();
      if (gpuCheck && found) await gpuCheck.request({ ...found, maker, adapters });
    },

    async status() {
      const status = await installer.status();
      const version = (localPath && (configured.version ?? await readEngineVersion(localPath))) || status.version;
      const program = await programVersion;
      return {
        ...status,
        version,
        installed: status.installed || Boolean(localPath),
        update_version: localPath ? null : status.update_version,
        available,
        default_engine: this.defaultEngine,
        recommended_engine: this.recommendedEngine,
        program_version: program,
        outdated: isOutdated(version, program),
      };
    },

    /** Chamado ao ligar e de tempos em tempos. Volta logo: o download segue em segundo plano. */
    async update() {
      if (!localPath) await installer.update();
    },

    async download() {
      if (!localPath) await installer.start();
      return this.status();
    },
  };
}
