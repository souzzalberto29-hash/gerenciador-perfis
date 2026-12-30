import { logger } from '../utils/logger.js';

const EVERY_MS = 5 * 60 * 1000;
/** Uma falha só pode ser um soluço da rede, ou o PC voltando da suspensão. */
const FAILURES_TO_WARN = 2;

/**
 * Vigia os proxies dos perfis abertos. Só avisa: não fecha nada, porque com o proxy fora do ar o
 * navegador não carrega os sites, mas também não sai pelo IP da máquina (test/proxyDrop.test.js).
 */
export class ProxyWatch {
  #service;
  #store;
  #profileName;
  #everyMs;
  #timer = null;
  #checking = null;
  /** id do proxy -> { count, since, last }: falhas seguidas, com a hora da primeira e da última */
  #failures = new Map();

  constructor({ service, store, profileName, everyMs = EVERY_MS }) {
    this.#service = service;
    this.#store = store;
    this.#profileName = profileName;
    this.#everyMs = everyMs;
  }

  start() {
    this.#timer = setInterval(() => this.check(), this.#everyMs);
  }

  stop() {
    clearInterval(this.#timer);
  }

  /** Uma rodada por vez. Nunca falha. */
  check() {
    this.#checking ??= this.#checkAll().finally(() => { this.#checking = null; });
    return this.#checking;
  }

  /** Os que falharam nas últimas vezes e ainda têm perfil aberto. */
  describe() {
    const down = [...this.#failures].filter(([, { count }]) => count >= FAILURES_TO_WARN);
    if (!down.length) return [];
    const open = this.#service.openProxies();
    const proxies = new Map(this.#store.list().map((proxy) => [proxy.id, proxy]));
    return down.flatMap(([id, { since, last }]) => {
      const proxy = proxies.get(id);
      if (!proxy || !open.has(id) || proxy.last_success_at > last) return []; // testado depois, e funcionou
      return [{ id, name: proxy.name, address: proxy.address, since, profiles: open.get(id).map(this.#profileName) }];
    });
  }

  async #checkAll() {
    const open = this.#service.openProxies();
    for (const id of this.#failures.keys()) if (!open.has(id)) this.#failures.delete(id);
    await Promise.all([...open.keys()].map((id) => this.#checkOne(id)));
  }

  async #checkOne(id) {
    let works;
    try {
      works = await this.#service.ping(id);
    } catch (error) {
      // Apagado, senha ilegível ou programa encerrando: não diz nada sobre o proxy.
      logger.debug('Proxy não conferido', { id, code: error.code });
      return;
    }
    const before = this.#failures.get(id);
    if (works) {
      this.#failures.delete(id);
      if (before?.count >= FAILURES_TO_WARN) logger.info('O proxy de um perfil aberto voltou a responder', { id });
      return;
    }
    const now = new Date().toISOString();
    const count = (before?.count ?? 0) + 1;
    this.#failures.set(id, { count, since: before?.since ?? now, last: now });
    if (count === FAILURES_TO_WARN) logger.warn('O proxy de um perfil aberto parou de responder', { id });
  }
}
