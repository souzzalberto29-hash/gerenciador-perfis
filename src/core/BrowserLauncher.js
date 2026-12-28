import { chromium } from 'playwright';
import { BrowserLaunchError, ConflictError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { parseProxy } from '../utils/proxy.js';
import { toContextOptions } from './fingerprint.js';
import { openProxyBridge } from './proxyBridge.js';

/**
 * Sem isto, uma chamada WebRTC sai direto pela internet e revela o IP real.
 * A mesma trava tem nomes diferentes no Chromium com janela e no sem janela.
 */
const WEBRTC_ONLY_VIA_PROXY = [
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
];

/** Tempo para confirmar que a última aba fechou mesmo (e não foi só trocada por outra). */
const LAST_PAGE_GRACE_MS = 500;

/** Abre e fecha os navegadores, um por perfil, respeitando o limite de abertos. */
export class BrowserLauncher {
  #maxOpen;
  #headless;
  #channel;
  #language;
  /** profileId -> { status, openedAt, context, ready, bridge } */
  #open = new Map();

  constructor({ maxOpen = 10, headless = false, channel, language } = {}) {
    this.#maxOpen = maxOpen;
    this.#headless = headless;
    this.#channel = channel;
    this.#language = language;
  }

  get maxOpen() {
    return this.#maxOpen;
  }

  /** Quantos estão abertos agora (não conta os que ainda estão abrindo ou fechando). */
  get openCount() {
    return [...this.#open.values()].filter((entry) => entry.status === 'open').length;
  }

  isOpen(profileId) {
    return this.#open.has(profileId);
  }

  /** "closed" | "opening" | "open" | "closing" */
  getStatus(profileId) {
    return this.#open.get(profileId)?.status ?? 'closed';
  }

  /** Contexto do Playwright de um perfil aberto (para automações e verificações). */
  getContext(profileId) {
    const context = this.#open.get(profileId)?.context;
    if (!context) throw new ConflictError('Este perfil não está aberto', 'PROFILE_NOT_OPEN');
    return context;
  }

  /** Abre o navegador do perfil. Recebe o perfil como o ProfileManager devolve. */
  async open(profile) {
    if (this.#open.has(profile.id)) {
      throw new ConflictError('Este perfil já está aberto', 'PROFILE_ALREADY_OPEN');
    }
    if (this.#open.size >= this.#maxOpen) {
      throw new ConflictError(
        `Limite de ${this.#maxOpen} navegadores abertos atingido. Feche um para abrir outro.`,
        'BROWSER_LIMIT_REACHED',
      );
    }

    // A vaga é reservada antes de qualquer await. Assim, vários pedidos
    // simultâneos não conseguem passar do limite nem abrir o mesmo perfil duas vezes.
    const entry = { status: 'opening', openedAt: null, context: null, ready: null, bridge: null };
    this.#open.set(profile.id, entry);
    logger.debug('Abrindo navegador', { profileId: profile.id });
    entry.ready = this.#launch(profile, entry);
    await entry.ready;
    return { profileId: profile.id, status: entry.status, openedAt: entry.openedAt };
  }

  /** Fecha o navegador do perfil. Se ele ainda estiver abrindo, espera abrir e fecha. */
  async close(profileId) {
    const entry = this.#open.get(profileId);
    if (!entry) throw new ConflictError('Este perfil não está aberto', 'PROFILE_NOT_OPEN');

    await entry.ready;
    entry.status = 'closing';
    await entry.context.close(); // fechamento normal: o Chromium grava cookies e sessão no disco
    this.#release(profileId, entry);
  }

  /** Fecha todos. Uma falha não impede os outros de fechar. */
  async closeAll() {
    const ids = [...this.#open.keys()];
    const results = await Promise.allSettled(ids.map((id) => this.close(id)));
    const closed = [];
    const failed = [];
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') closed.push(ids[i]);
      else {
        logger.error(`Falha ao fechar o navegador ${ids[i]}`, result.reason);
        failed.push({ profileId: ids[i], message: result.reason.message });
      }
    });
    return { closed, failed };
  }

  async #launch(profile, entry) {
    try {
      entry.bridge = await openProxyBridge(parseProxy(profile.proxy));
      const { proxy } = entry.bridge;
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
      entry.context = context;
      entry.status = 'open';
      entry.openedAt = new Date().toISOString();
      this.#watch(profile.id, entry);
      logger.info('Navegador aberto', { profileId: profile.id, name: profile.name });
    } catch (error) {
      this.#release(profile.id, entry);
      throw new BrowserLaunchError(
        'Não foi possível abrir o navegador. Verifique se o Chromium está instalado (npm run setup) ' +
          'e se a pasta do perfil não está em uso por outro navegador.',
        error,
      );
    }
  }

  /** Libera a vaga também quando o usuário fecha a janela na mão ou o navegador cai. */
  #watch(profileId, entry) {
    const { context } = entry;
    context.on('close', () => this.#release(profileId, entry));

    // No macOS, fechar a última janela não encerra o navegador: encerramos aqui.
    const closeIfEmpty = () => {
      setTimeout(() => {
        if (entry.status !== 'open' || context.pages().length > 0) return;
        this.close(profileId).catch((error) => {
          // Se já fechou sozinho nesse meio tempo, não há nada a fazer.
          if (error.code !== 'PROFILE_NOT_OPEN') logger.error(`Falha ao fechar o navegador ${profileId}`, error);
        });
      }, LAST_PAGE_GRACE_MS);
    };
    const watchPage = (page) => page.on('close', closeIfEmpty);
    context.pages().forEach(watchPage);
    context.on('page', watchPage);
  }

  /** Só remove se ainda for a mesma abertura (o perfil pode ter sido reaberto). */
  #release(profileId, entry) {
    if (this.#open.get(profileId) !== entry) return;
    this.#open.delete(profileId);
    entry.bridge?.close().catch((error) => logger.error(`Falha ao fechar a ponte de proxy de ${profileId}`, error));
    // Em "opening" ele nem chegou a abrir: esse caso já sai no log como erro.
    if (entry.status !== 'opening') logger.info('Navegador fechado', { profileId });
  }
}
