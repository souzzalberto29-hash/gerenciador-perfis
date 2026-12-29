import os from 'node:os';
import { openLocalProxy } from './localProxy.js';
import { assertNotNewer, readEngineVersion } from './version.js';
import { openNative } from './nativeProcess.js';
import { requireSeed } from './seed.js';
import { WEBRTC_NORMAL, WEBRTC_ONLY_VIA_PROXY } from './webrtc.js';

/** "pt-BR" -> "pt-BR,pt,en-US,en", a mesma lista que o Chrome monta sozinho. */
export function acceptLanguages(locale) {
  return [...new Set([locale, locale.split('-')[0], 'en-US', 'en'])].join(',');
}

/** Disfarces do motor que se denunciam ou quebram sites. Medições em README.md, nesta pasta. */
export const DISABLED_SPOOFING = Object.freeze(['gpu', 'audio', 'font', 'canvas', 'clientrects']);

const languageArgs = (locale) => (locale ? [`--lang=${locale}`, `--accept-lang=${acceptLanguages(locale)}`] : []);

/**
 * Opções do fingerprint-chromium. Do perfil só entram idioma e fuso: user-agent,
 * platform e placa de vídeo digitados à mão contradizem o resto do navegador.
 *
 * Os disfarces de DISABLED_SPOOFING ficam desligados porque se denunciam: o WebGL diz
 * NVIDIA e o WebGPU diz Intel; o áudio devolve uma taxa diferente da pedida; somem fontes
 * que todo Windows tem, como a Tahoma; as medidas da página saem alteradas; e o do canvas
 * ainda faz measureText devolver quase zero, o que quebra sites que desenham texto.
 */
export function fingerprintChromiumArgs(profile, { language, version, disableSpoofing = DISABLED_SPOOFING } = {}) {
  const { locale, timezoneId } = profile.fingerprint_config;
  return [
    `--fingerprint=${requireSeed(profile)}`,
    '--fingerprint-platform=windows',
    '--fingerprint-brand=Chrome',
    // Sem isto o motor sorteia uma versão completa, às vezes mais antiga que ele mesmo.
    ...(version ? [`--fingerprint-brand-version=${version}`] : []),
    // Sem isto o motor sorteia combinações que não existem, como 18 ou 26 núcleos.
    `--fingerprint-hardware-concurrency=${os.availableParallelism()}`,
    ...(disableSpoofing.length ? [`--disable-spoofing=${disableSpoofing.join(',')}`] : []),
    ...languageArgs(locale ?? language),
    ...(timezoneId ? [`--timezone=${timezoneId}`] : []),
  ];
}

/** Chromium comum: só o idioma é ajustável sem automação. */
export function chromiumArgs(profile, { language } = {}) {
  return languageArgs(profile.fingerprint_config.locale ?? language);
}

/** Abre o navegador sem automação nenhuma, para uso manual. */
export class ManualEngine {
  name;
  #executablePath;
  #profileArgs;
  #language;
  #version;
  #extraArgs;

  constructor({ name, executablePath, profileArgs = chromiumArgs, language, version, extraArgs = [] }) {
    if (!executablePath) throw new Error(`O motor "${name}" precisa do caminho do navegador`);
    this.name = name;
    this.#executablePath = executablePath;
    this.#profileArgs = profileArgs;
    this.#language = language;
    this.#version = version;
    this.#extraArgs = extraArgs;
  }

  async launch(profile, { proxy, url } = {}) {
    const version = this.#version ?? await readEngineVersion(this.#executablePath);
    await assertNotNewer(profile.userDataDir, version);
    const bridge = await openLocalProxy(proxy);
    try {
      const browser = await openNative({
        executablePath: this.#executablePath,
        userDataDir: profile.userDataDir,
        url,
        args: [
          ...this.#profileArgs(profile, { language: this.#language, version }),
          ...(bridge.server ? [`--proxy-server=${bridge.server}`, ...WEBRTC_ONLY_VIA_PROXY] : WEBRTC_NORMAL),
          ...this.#extraArgs,
        ],
      });
      return {
        context: null, // sem automação não há como controlar as páginas
        version,
        pid: browser.pid,
        closed: browser.exited.then(() => bridge.close()),
        close: () => browser.close(),
      };
    } catch (error) {
      await bridge.close();
      throw error;
    }
  }
}
