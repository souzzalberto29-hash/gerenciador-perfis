import { AppError, ConflictError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { DEFAULT_LOOKUP_URL, lookupExitIp, ProxyTestError } from './ipLookup.js';

const MAX_CONCURRENT_TESTS = 4;
const TIMEOUT_MS = 20000;
/** A resposta do fornecedor é descartada: basta ler um pouco para o pedido terminar. */
const MAX_ROTATION_BYTES = 64 * 1024;

/** O que sai para a rede: testar e girar proxies. */
export class ProxyService {
  #store;
  #launcher;
  #lookupUrl;
  #timeoutMs;
  /** id do proxy -> 'testing' | 'rotating' */
  #busy = new Map();
  /** id do perfil -> proxy com que o navegador dele abriu (o perfil pode ter trocado depois) */
  #openedWith = new Map();
  #running = 0;
  #queue = [];
  #stop = new AbortController();
  #pending = new Set();

  constructor({ store, browserLauncher, lookupUrl = DEFAULT_LOOKUP_URL, timeoutMs = TIMEOUT_MS }) {
    this.#store = store;
    this.#launcher = browserLauncher;
    this.#lookupUrl = lookupUrl;
    this.#timeoutMs = timeoutMs;
  }

  /** Lança se o proxy estiver sendo testado ou girado. */
  assertIdle(id) {
    const state = this.#busy.get(id);
    if (!state) return;
    throw new ConflictError(`Este proxy está sendo ${state === 'testing' ? 'testado' : 'girado'}. Espere terminar.`, 'PROXY_BUSY');
  }

  /** Chame logo antes de abrir o navegador: não deixa abrir no meio de uma rotação. */
  beforeOpen(profile) {
    if (this.#busy.get(profile.proxy_id) === 'rotating') this.assertIdle(profile.proxy_id);
    // Um pedido repetido com o navegador aberto será recusado: não pode mudar o registro.
    if (!this.#launcher.isOpen(profile.id)) this.#openedWith.set(profile.id, profile.proxy_id);
  }

  /** Testa e devolve o proxy com o resultado. Poucos por vez: os demais esperam. */
  test(id) {
    this.#store.get(id);
    return this.#exclusive(id, 'testing', async () => {
      await this.#takeSlot();
      try {
        this.#stop.signal.throwIfAborted();
        const result = await lookupExitIp({
          connection: this.#store.getConnection(id),
          lookupUrl: this.#lookupUrl,
          timeoutMs: this.#timeoutMs,
          signal: this.#stop.signal,
        });
        this.#stop.signal.throwIfAborted();
        this.#store.recordSuccess(id, result);
      } catch (error) {
        if (this.#stop.signal.aborted) throw stopping();
        if (!(error instanceof ProxyTestError)) throw error;
        this.#store.recordFailure(id, error.message);
      } finally {
        this.#releaseSlot();
      }
      const proxy = this.#store.get(id);
      logger.info('Proxy testado', { id, ok: proxy.last_test_ok });
      return proxy;
    });
  }

  /** Pede um IP novo ao fornecedor. Trocar o IP com o perfil aberto derrubaria a sessão dele. */
  rotate(id) {
    const { profiles } = this.#store.get(id);
    const rotationUrl = this.#store.getRotationUrl(id);
    if (!rotationUrl) throw new ValidationError('Este proxy não tem link de rotação');
    if (this.#isInUse(id, profiles)) {
      throw new ConflictError('Feche os perfis que usam este proxy antes de girar o IP', 'PROFILE_OPEN');
    }
    return this.#exclusive(id, 'rotating', async () => {
      // Antes do pedido: mesmo se a resposta falhar, o IP pode ter mudado.
      this.#store.recordRotation(id);
      await this.#callProvider(rotationUrl);
      logger.info('Proxy girado', { id });
      return this.#store.get(id);
    });
  }

  /** Interrompe o que estiver em andamento, para o banco poder fechar. */
  async stop() {
    this.#stop.abort();
    for (const start of this.#queue.splice(0)) start();
    await Promise.allSettled(this.#pending);
  }

  #isInUse(id, profiles) {
    for (const [profileId, proxyId] of this.#openedWith) {
      if (!this.#launcher.isOpen(profileId)) this.#openedWith.delete(profileId);
      else if (proxyId === id) return true;
    }
    // Aberto sem passar pela API: vale o proxy que está no perfil.
    return profiles.some((p) => this.#launcher.isOpen(p.id) && !this.#openedWith.has(p.id));
  }

  /** O fetch já recusa redirecionamento para algo que não seja http ou https. */
  async #callProvider(url) {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    let status;
    try {
      const response = await fetch(url, { signal: AbortSignal.any([timeout, this.#stop.signal]) });
      status = response.status;
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.length;
        if (size > MAX_ROTATION_BYTES) break;
      }
    } catch {
      if (this.#stop.signal.aborted) throw stopping();
      // O erro original não segue adiante: ele pode citar o link, que é segredo.
      throw rotationFailed(timeout.aborted ? 'O fornecedor demorou demais para responder' : 'Não foi possível falar com o fornecedor');
    }
    if (status < 200 || status > 299) throw rotationFailed(`O fornecedor respondeu com erro ${status}`);
  }

  async #exclusive(id, state, action) {
    this.assertIdle(id);
    this.#busy.set(id, state);
    const work = action().finally(() => {
      this.#busy.delete(id);
      this.#pending.delete(work);
    });
    this.#pending.add(work);
    return work;
  }

  async #takeSlot() {
    if (this.#running >= MAX_CONCURRENT_TESTS) await new Promise((resolve) => { this.#queue.push(resolve); });
    else this.#running += 1;
  }

  /** A vaga passa direto para o próximo da fila. */
  #releaseSlot() {
    const next = this.#queue.shift();
    if (next) next();
    else this.#running -= 1;
  }
}

const stopping = () => new AppError('O programa está encerrando', { status: 503, code: 'SHUTTING_DOWN' });
const rotationFailed = (message) => new AppError(message, { status: 502, code: 'ROTATION_FAILED' });
