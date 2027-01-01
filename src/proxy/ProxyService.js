import { needsProxyRegion, resolveRegion } from '../core/region.js';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { formatProxyUrl } from '../utils/proxy.js';
import { DEFAULT_LOOKUP_URL, DEFAULT_PING_URL, IpLookupError, lookupExitIp, pingProxy, ProxyTestError } from './ipLookup.js';

const MAX_CONCURRENT_TESTS = 4;
const TIMEOUT_MS = 20000;
const PING_TIMEOUT_MS = 10000;
/** A resposta do fornecedor é descartada: basta ler um pouco para o pedido terminar. */
const MAX_ROTATION_BYTES = 64 * 1024;

const countryNames = new Intl.DisplayNames('pt-BR', { type: 'region' });
const countryLabel = (code) => `${countryNames.of(code)} (${code})`;
const MAX_NAMES = 3;
/** O vencimento vem como a meia-noite UTC do dia. */
const day = (iso) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'UTC' });

/** O que sai para a rede: testar e girar proxies. E o que o perfil precisa saber do proxy para abrir. */
export class ProxyService {
  #store;
  #settings;
  #launcher;
  #lookupUrl;
  #pingUrl;
  #timeoutMs;
  #language;
  #copyText;
  /** id do proxy -> { state: 'testing' | 'rotating', work: promessa do que está em andamento } */
  #busy = new Map();
  /** ids dos perfis esperando o teste do proxy para abrir */
  #preparing = new Set();
  /** id do perfil -> proxy com que o navegador dele abriu (o perfil pode ter trocado depois) */
  #openedWith = new Map();
  #running = 0;
  #queue = [];
  #stop = new AbortController();
  #pending = new Set();

  constructor({ store, settings = null, browserLauncher, lookupUrl = DEFAULT_LOOKUP_URL, pingUrl = DEFAULT_PING_URL, timeoutMs = TIMEOUT_MS, language, copyText = null }) {
    this.#store = store;
    this.#settings = settings;
    this.#launcher = browserLauncher;
    this.#lookupUrl = lookupUrl;
    this.#pingUrl = pingUrl;
    this.#timeoutMs = timeoutMs;
    this.#language = language;
    this.#copyText = copyText;
  }

  /** Lança se o proxy estiver sendo testado ou girado. */
  assertIdle(id) {
    const state = this.#busy.get(id)?.state;
    if (!state) return;
    throw new ConflictError(`Este proxy está sendo ${state === 'testing' ? 'testado' : 'girado'}. Espere terminar.`, 'PROXY_BUSY');
  }

  /**
   * Testa o proxy, sempre, e devolve o perfil com fuso e idioma decididos. Abra logo em seguida,
   * sem esperar mais nada: o que foi conferido aqui pode mudar.
   *
   * @param {() => object} readProfile lê o perfil do banco (é lido de novo depois do teste)
   * @param {{ force?: boolean, askSharedIp?: boolean }} options force = o usuário confirmou a mudança de país;
   *   askSharedIp = recusar com IP_SHARED se outro perfil sai pelo mesmo IP, para a tela perguntar
   */
  async prepareOpen(readProfile, { force = false, askSharedIp = false } = {}) {
    const profile = readProfile();
    if (this.#launcher.isOpen(profile.id)) throw new ConflictError('Este perfil já está aberto', 'PROFILE_ALREADY_OPEN');
    if (this.#preparing.has(profile.id)) throw new ConflictError('Este perfil já está sendo aberto', 'PROFILE_ALREADY_OPEN');
    this.#preparing.add(profile.id);
    try {
      if (profile.proxy_id) await this.#checkProxy(profile);
      const current = readProfile(); // pode ter sido alterado ou apagado durante o teste
      if (current.proxy_id !== profile.proxy_id) {
        throw new ConflictError('O proxy do perfil foi trocado enquanto ele abria. Tente de novo.', 'PROFILE_CHANGED');
      }
      if (current.proxy_id) this.#store.getConnection(current.proxy_id); // lança se a senha estiver ilegível
      const proxy = current.proxy_id ? this.#store.get(current.proxy_id) : null;
      this.#checkSharedIp(current, proxy, askSharedIp); // antes do país: quem não vai abrir não confirma nada
      if (needsProxyRegion(current)) this.#checkCountry(proxy, force);
      const ready = resolveRegion(current, { proxy, language: this.#language });
      this.#beforeOpen(ready);
      return ready;
    } finally {
      this.#preparing.delete(profile.id);
    }
  }

  /** Só volta sem erro se o proxy funcionar e houver dados dele para o que estiver no automático. */
  async #checkProxy(profile) {
    const id = profile.proxy_id;
    const { purchase } = this.#store.get(id);
    // Quem diz que venceu é o servidor. A data sozinha não serve: ela é só o dia, e ainda há uma folga depois.
    if (purchase?.expired) {
      throw new ConflictError(`O proxy deste perfil venceu em ${day(purchase.expires_at)}, e o IP dele não volta. O perfil não foi aberto. Compre outro em Proxies e troque no perfil.`, 'PROXY_EXPIRED');
    }
    try {
      // Outro perfil com o mesmo proxy, ou a tela de proxies, pode já estar testando.
      const running = this.#busy.get(id);
      const proxy = await (running?.state === 'testing' ? running.work : this.test(id));
      if (!proxy.last_test_ok) {
        if (purchase && Date.parse(purchase.expires_at) <= Date.now()) {
          throw new ConflictError(`O proxy não funcionou, e o perfil não foi aberto. O prazo dele é ${day(purchase.expires_at)}: renove logo para não perder o IP.`, 'PROXY_RENEW');
        }
        throw new AppError(`O proxy não funcionou, e o perfil não foi aberto. ${proxy.last_test_error}`, { status: 502, code: 'PROXY_FAILED' });
      }
    } catch (error) {
      if (!(error instanceof IpLookupError)) throw error;
      // O proxy respondeu; quem falhou foi o serviço. O último sucesso serve, mesmo antigo.
      if (needsProxyRegion(profile) && !this.#store.get(id).last_success_at) {
        throw new IpLookupError(`${error.message.replace(/\.$/, '')}. Este proxy nunca foi testado com sucesso, então não dá para saber o fuso. Tente mais tarde ou escolha fuso e idioma à mão.`);
      }
      logger.warn('Consulta de IP falhou: usando os últimos dados do proxy', { id });
    }
  }

  /** A mudança continua pendente até alguém confirmar, mesmo que o proxy seja testado de novo. */
  #checkCountry({ id, accepted_country: before, last_country: now }, force) {
    if (!before || before === now) return;
    if (!force) {
      throw new ConflictError(`O país do proxy mudou de ${countryLabel(before)} para ${countryLabel(now)}.`, 'COUNTRY_CHANGED');
    }
    this.#store.acceptCountry(id);
    logger.info('Mudança de país confirmada', { id, from: before, to: now });
  }

  /**
   * Dois perfis no mesmo IP podem ser ligados pelos sites. Sem proxy, o IP é o da internet do PC:
   * aí só avisa, senão quem ainda não tem proxy não abriria o segundo perfil.
   */
  #checkSharedIp(profile, proxy, ask) {
    const blocked = Boolean(proxy) && this.#settings?.get().shared_ip === 'block';
    if (!blocked && !ask) return;
    const exits = new Set(proxy ? this.#store.sameExit(proxy.id) : [null]);
    const isOpen = ({ id }) => this.#launcher.isOpen(id);
    const others = this.#store.liveProfiles().filter((other) => other.id !== profile.id
      // Aberto, vale também o proxy com que ele abriu: o perfil pode ter trocado depois.
      && (exits.has(other.proxy_id) || (isOpen(other) && exits.has(this.#openedWith.get(other.id)))));
    if (!others.length) return;
    const names = [...others.filter(isOpen).map(({ name }) => `${name} (aberto agora)`), ...others.filter((other) => !isOpen(other)).map(({ name }) => name)];
    const rest = names.length > MAX_NAMES ? ` e mais ${names.length - MAX_NAMES}` : '';
    const exit = proxy ? `Este perfil sai pelo mesmo IP${proxy.last_ip ? ` (${proxy.last_ip})` : ''} de` : 'Este perfil está sem proxy e sai pela internet deste PC, igual a';
    throw new ConflictError(`${exit}: ${names.slice(0, MAX_NAMES).join(', ')}${rest}.${blocked ? ' O perfil não foi aberto.' : ''}`, blocked ? 'IP_SHARED_BLOCKED' : 'IP_SHARED');
  }

  /** Não deixa abrir no meio de uma rotação e anota por qual proxy o perfil saiu. */
  #beforeOpen(profile) {
    if (this.#busy.get(profile.proxy_id)?.state === 'rotating') this.assertIdle(profile.proxy_id);
    this.#openedWith.set(profile.id, profile.proxy_id);
  }

  /** Copia o proxy inteiro, com a senha, direto daqui: ela não passa pela API nem pela tela. */
  copy(id) {
    const connection = this.#store.getConnection(id);
    if (!this.#copyText) throw new NotFoundError('Copiar o proxy só funciona no aplicativo');
    this.#copyText(formatProxyUrl(connection));
    logger.info('Proxy copiado', { id });
    return { id };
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
        if (await this.#reaches(id)) throw new IpLookupError('O proxy funciona, mas o serviço de consulta de IP não respondeu por ele');
        this.#store.recordFailure(id, error.message);
      } finally {
        this.#releaseSlot();
      }
      const proxy = this.#store.get(id);
      logger.info('Proxy testado', { id, ok: proxy.last_test_ok });
      return proxy;
    });
  }

  /** O proxy responde? Não mexe no último teste nem gasta uma consulta de IP. */
  ping(id) {
    const work = (async () => {
      await this.#takeSlot();
      try {
        this.#stop.signal.throwIfAborted();
        return await this.#reaches(id);
      } catch (error) {
        throw this.#stop.signal.aborted ? stopping() : error;
      } finally {
        this.#releaseSlot();
      }
    })().finally(() => this.#pending.delete(work));
    this.#pending.add(work);
    return work;
  }

  /** @returns {Map<string, string[]>} id do proxy -> ids dos perfis abertos com ele */
  openProxies() {
    const open = new Map();
    for (const [profileId, proxyId] of this.#openedWith) {
      if (proxyId && this.#launcher.isOpen(profileId)) open.set(proxyId, [...(open.get(proxyId) ?? []), profileId]);
    }
    return open;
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

  #reaches(id) {
    return pingProxy({
      connection: this.#store.getConnection(id),
      pingUrl: this.#pingUrl,
      timeoutMs: Math.min(this.#timeoutMs, PING_TIMEOUT_MS),
      signal: this.#stop.signal,
    });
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
    const entry = { state, work: null };
    this.#busy.set(id, entry);
    const work = action().finally(() => {
      this.#busy.delete(id);
      this.#pending.delete(work);
    });
    entry.work = work;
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
