import { ManualEngine, fingerprintChromiumArgs } from './ManualEngine.js';
import { PlaywrightEngine } from './PlaywrightEngine.js';

/**
 * Um motor tem `name` e `launch(profile, { proxy, url })`, que devolve a sessão:
 *   context  contexto do Playwright, ou null no modo manual
 *   version  versão completa do navegador que abriu
 *   closed   promessa que termina quando o navegador fecha, por qualquer motivo
 *   close()  fecha com calma; devolve { clean }, false se precisou forçar
 *
 * `version` é a versão completa do navegador; sem ela, é lida da pasta do executável.
 */
export function createEngine({ name = 'playwright', executablePath, version, headless, channel, language } = {}) {
  switch (name) {
    case 'playwright':
      return new PlaywrightEngine({ headless, channel, language });
    case 'fingerprint-chromium':
      return new ManualEngine({ name, executablePath, version, language, profileArgs: fingerprintChromiumArgs });
    case 'chromium-manual': // qualquer Chromium ou o Chrome instalado, sem automação
      return new ManualEngine({ name, executablePath, language });
    default:
      throw new Error(`Motor desconhecido: ${name}`);
  }
}
