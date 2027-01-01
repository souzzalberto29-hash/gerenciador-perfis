import { gzipSync } from 'node:zlib';
import { identityFor } from './identity.js';
import { openLocalProxy } from './localProxy.js';
import { assertNotNewer, readEngineVersion } from './version.js';
import { openNative } from './nativeProcess.js';
import { readPc } from './pc.js';
import { requireSeed } from './seed.js';
import { startupTabsArgs } from './startupTabs.js';
import { WEBRTC_NORMAL, WEBRTC_ONLY_VIA_PROXY } from './webrtc.js';

/** "pt-BR" -> "pt-BR,pt,en-US,en", a mesma lista que o Chrome monta sozinho. */
export function acceptLanguages(locale) {
  return [...new Set([locale, locale.split('-')[0], 'en-US', 'en'])].join(',');
}

const languageArgs = (locale) => (locale ? [`--lang=${locale}`, `--accept-lang=${acceptLanguages(locale)}`] : []);

/** A identidade no formato que o Clearcote lê: JSON compactado, em base64. */
function profileArg({ threads, memory, screen, gpu }) {
  const profile = {
    hardware_concurrency: threads,
    device_memory: memory,
    screen: {
      width: screen.width, height: screen.height, avail_width: screen.availWidth, avail_height: screen.availHeight,
      color_depth: 24, device_pixel_ratio: screen.scale,
    },
    ...(gpu && {
      webgl: { webgl1: { debug: { UNMASKED_VENDOR_WEBGL: gpu.vendor, UNMASKED_RENDERER_WEBGL: gpu.renderer } } },
      webgpu: { vendor: gpu.maker, architecture: gpu.architecture },
    }),
  };
  return `--fingerprint-profile=${gzipSync(JSON.stringify(profile)).toString('base64')}`;
}

/**
 * Opções do Clearcote. Do perfil entram semente, idioma, fuso e a identidade já decidida em
 * hardwareIdentity.js. Sem ela (laboratório e testes), tela, processador, memória e placa saem da semente.
 *
 * Vão todos juntos em --fingerprint-profile porque, passados um a um, a tela não chega às consultas
 * de CSS e o site vê duas telas. O ruído de canvas, áudio e medidas fica desligado: um site consegue
 * provar que ele existe. Medições em README.md, nesta pasta.
 *
 * --use-adapter-luid obriga o navegador a desenhar pela placa da marca que o perfil declara, mesmo que o
 * Windows prefira outra. Com um número que não existe mais, ele volta a escolher sozinho.
 */
export async function clearcoteArgs(profile, { language, version, pc } = {}) {
  const seed = requireSeed(profile);
  const { locale, timezoneId } = profile.fingerprint_config;
  const computer = pc ?? await readPc();
  const identity = profile.identity ?? identityFor(seed, computer, profile.identity_slot);
  const adapter = computer.adapters?.[identity.gpu?.maker];
  return [
    `--fingerprint=${seed}`,
    '--fingerprint-platform=windows',
    '--fingerprint-brand=Chrome',
    // Sem isto o motor sorteia uma versão completa, às vezes mais antiga que ele mesmo.
    ...(version ? [`--fingerprint-brand-version=${version}`] : []),
    profileArg(identity),
    // As duas juntas: só a primeira declara toque sem os eventos de toque.
    ...(identity.touch ? ['--fingerprint-max-touch-points=10', '--touch-events=enabled'] : []),
    ...(identity.gpu ? [] : ['--disable-gpu-string-spoof']),
    ...(adapter ? [`--use-adapter-luid=${adapter}`] : []),
    '--disable-canvas-noise',
    '--disable-fingerprint-noise',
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
    const profileArgs = await this.#profileArgs(profile, { language: this.#language, version });
    const bridge = await openLocalProxy(proxy);
    try {
      const browser = await openNative({
        executablePath: this.#executablePath,
        userDataDir: profile.userDataDir,
        url,
        args: [
          ...profileArgs,
          ...(url ? [] : await startupTabsArgs(profile.userDataDir)), // com endereço pedido, abre só ele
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
