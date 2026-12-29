import { createEngine } from '../engine/index.js';
import { DEFAULT_ENGINE } from '../engine/names.js';
import { AppError, BrowserLaunchError, ConflictError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { parseProxy, PASSWORD_MASK } from '../utils/proxy.js';

/** Tempo para confirmar que a última aba fechou mesmo (e não foi só trocada por outra). */
const LAST_PAGE_GRACE_MS = 500;

/** Última barreira: perfil com proxy nunca sai pelo IP real nem tenta com a senha escondida. */
function readProxy(profile) {
  const proxy = parseProxy(profile.proxy);
  if (profile.proxy_unreadable || proxy?.password === PASSWORD_MASK || (profile.proxy_id && !proxy)) {
    throw new ConflictError('O proxy deste perfil está sem a senha, e o perfil não foi aberto. Digite a senha de novo em Proxies.', 'PROXY_SECRET_UNREADABLE');
  }
  return proxy;
}

/** Abre e fecha os navegadores, um por perfil, respeitando o limite de abertos. */
export class BrowserLauncher {
  #maxOpen;
  #getEngine;
  #beforeOpen;
  /** profileId -> { status, openedAt, session, ready } */
  #open = new Map();

  /**
   * `getEngine(nome)` devolve o motor que o perfil escolheu. Para testes e scripts, `engine`
   * vale para todos os perfis; sem nenhum dos dois, só abre perfis do navegador padrão.
   * `beforeOpen(id)` roda com a vaga já reservada: libera a pasta do perfil ou lança o motivo de não poder.
   */
  constructor({ maxOpen = 10, headless = false, channel, language, engine, getEngine, beforeOpen = async () => {} } = {}) {
    this.#maxOpen = maxOpen;
    this.#beforeOpen = beforeOpen;
    if (getEngine || engine) this.#getEngine = getEngine ?? (() => engine);
    else {
      const standard = createEngine({ headless, channel, language });
      this.#getEngine = (name) => {
        if (name === DEFAULT_ENGINE) return standard;
        // Abrir no padrão, que é mais novo, impediria o perfil de voltar ao navegador dele.
        throw new ConflictError('Este perfil usa outro navegador, que não está disponível aqui', 'ENGINE_UNAVAILABLE');
      };
    }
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
    const session = this.#open.get(profileId)?.session;
    if (!session) throw new ConflictError('Este perfil não está aberto', 'PROFILE_NOT_OPEN');
    if (!session.context) throw new ConflictError('Este perfil está aberto no modo manual, sem automação', 'NO_AUTOMATION');
    return session.context;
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
    const entry = { status: 'opening', openedAt: null, session: null, ready: null };
    this.#open.set(profile.id, entry);
    logger.debug('Abrindo navegador', { profileId: profile.id });
    entry.ready = this.#launch(profile, entry);
    await entry.ready;
    return { profileId: profile.id, status: entry.status, openedAt: entry.openedAt, engineVersion: entry.session.version ?? null };
  }

  /** Fecha o navegador do perfil. Se ele ainda estiver abrindo, espera abrir e fecha. */
  async close(profileId) {
    const entry = this.#open.get(profileId);
    if (!entry) throw new ConflictError('Este perfil não está aberto', 'PROFILE_NOT_OPEN');

    await entry.ready;
    entry.status = 'closing';
    const { clean } = await entry.session.close();
    if (!clean) logger.warn('O navegador não fechou sozinho e foi encerrado à força', { profileId });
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
      await this.#beforeOpen(profile.id);
      const proxy = readProxy(profile);
      const engine = await this.#getEngine(profile.engine ?? DEFAULT_ENGINE);
      entry.session = await engine.launch(profile, { proxy });
      entry.status = 'open';
      entry.openedAt = new Date().toISOString();
      this.#watch(profile.id, entry);
      logger.info('Navegador aberto', { profileId: profile.id, name: profile.name, engine: engine.name, version: entry.session.version });
    } catch (error) {
      this.#release(profile.id, entry);
      if (error instanceof AppError) throw error; // já explica o motivo
      throw new BrowserLaunchError(
        'Não foi possível abrir o navegador. Verifique se o Chromium está instalado (npm run setup) ' +
          'e se a pasta do perfil não está em uso por outro navegador.',
        error,
      );
    }
  }

  /** Libera a vaga também quando o usuário fecha a janela na mão ou o navegador cai. */
  #watch(profileId, entry) {
    const { context, closed } = entry.session;
    closed
      .catch((error) => logger.error(`Falha ao encerrar a ponte de proxy de ${profileId}`, error))
      .then(() => this.#release(profileId, entry));
    if (!context) return; // no modo manual, o navegador encerra sozinho com a última janela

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
    // Em "opening" ele nem chegou a abrir: esse caso já sai no log como erro.
    if (entry.status !== 'opening') logger.info('Navegador fechado', { profileId });
  }
}
