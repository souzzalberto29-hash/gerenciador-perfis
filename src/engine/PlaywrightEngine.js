import { chromium } from 'playwright';
import { toContextOptions } from '../core/fingerprint.js';
import { openProxyBridge } from '../core/proxyBridge.js';
import { WEBRTC_ONLY_VIA_PROXY } from './webrtc.js';

/** Chromium do Playwright: o motor original, com automação. Serve de alternativa. */
export class PlaywrightEngine {
  name = 'playwright';
  #headless;
  #channel;
  #language;

  constructor({ headless = false, channel, language } = {}) {
    this.#headless = headless;
    this.#channel = channel;
    this.#language = language;
  }

  async launch(profile, { proxy: realProxy } = {}) {
    const bridge = await openProxyBridge(realProxy);
    try {
      const { proxy } = bridge;
      const context = await chromium.launchPersistentContext(profile.userDataDir, {
        headless: this.#headless,
        channel: this.#channel,
        locale: this.#language,
        proxy,
        // Sem proxy não há IP a esconder, e a trava pioraria chamadas de vídeo.
        args: proxy ? WEBRTC_ONLY_VIA_PROXY : [],
        ...toContextOptions(profile.fingerprint_config),
        // Quem trata o encerramento é o index.js, que fecha tudo com calma.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      });
      const closed = new Promise((resolve) => { context.on('close', resolve); });
      return {
        context,
        version: context.browser()?.version(),
        closed: closed.then(() => bridge.close()),
        close: async () => {
          await context.close(); // fechamento normal: o Chromium grava cookies e sessão no disco
          return { clean: true };
        },
      };
    } catch (error) {
      await bridge.close();
      throw error;
    }
  }
}
