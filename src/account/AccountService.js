import os from 'node:os';
import { AppError, ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { authorizationStatus, readAuthorization } from './authorization.js';
import { createAccountClient } from './client.js';
import { SessionStore } from './sessionStore.js';

const RENEW_EVERY_MS = 15 * 60 * 1000;

const BLOCKED = {
  signed_out: { status: 401, code: 'LOGIN_REQUIRED', message: 'Entre na sua conta para continuar.' },
  expired: { status: 403, code: 'ACCOUNT_EXPIRED', message: 'O seu plano venceu. Seus perfis continuam guardados e voltam a abrir assim que você renovar.' },
  offline: { status: 403, code: 'ACCOUNT_CHECK_NEEDED', message: 'Faz tempo que o programa não consegue confirmar a sua conta. Conecte à internet para abrir perfis.' },
};

/**
 * A conta que está usando o programa: entra, sai e confirma com o servidor de tempos em tempos.
 * `onEnter(authorization)` prepara os dados da empresa e `onLeave()` fecha tudo dela.
 * `onReady()` vem depois de `onEnter`, quando `shop` já pode ser chamado.
 */
export class AccountService {
  #config;
  #client;
  #store;
  #onEnter;
  #onLeave;
  #onReady;
  #now;
  #installation;
  /** { token, text, authorization, receivedAt } de quem está dentro, ou null */
  #session = null;
  #queue = Promise.resolve();
  #renewing = null;
  #timer = null;
  #stopped = false;

  constructor({ account, version, dataDir, onEnter, onLeave, onReady, now = Date.now }) {
    this.#config = account;
    this.#client = createAccountClient({ url: account.url, version });
    this.#store = new SessionStore(dataDir);
    this.#installation = this.#store.installation();
    this.#onEnter = onEnter;
    this.#onLeave = onLeave;
    this.#onReady = onReady;
    this.#now = now;
  }

  /** Volta com a sessão guardada, se houver. Não espera a internet. */
  async start() {
    await this.#exclusive(async () => {
      const saved = this.#store.load();
      const authorization = saved && this.#read(saved.authorization);
      if (authorization) await this.#enter({ token: saved.token, text: saved.authorization, authorization, receivedAt: saved.receivedAt });
    });
    const renew = () => this.renew().catch((error) => logger.error('Falha ao confirmar a conta', error));
    renew();
    this.#timer = setInterval(renew, RENEW_EVERY_MS);
  }

  /** Espera o que estiver no meio. Depois disto, ninguém mais entra nem sai. */
  async stop() {
    clearInterval(this.#timer);
    this.#stopped = true;
    await this.#queue;
  }

  /** @returns {'signed_out'|'active'|'expired'|'offline'} */
  get status() {
    return this.#session ? authorizationStatus(this.#session.authorization, this.#session.receivedAt, this.#now()) : 'signed_out';
  }

  get maxProfiles() {
    return this.#session?.authorization.limites.perfis ?? 0;
  }

  /** Para a interface. O código da sessão nunca sai daqui. */
  describe() {
    const { url } = this.#config;
    const status = this.status;
    return {
      enabled: true,
      status,
      message: status === 'active' || status === 'signed_out' ? null : BLOCKED[status].message,
      email: this.#session?.authorization.pessoa.email ?? null,
      max_profiles: this.#session ? this.maxProfiles : null,
      links: { sign_up: `${url}/criar-conta`, forgot_password: `${url}/esqueci-a-senha`, account: `${url}/conta`, support: `${url}/suporte` },
    };
  }

  async login({ email, password } = {}) {
    if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
      throw new ValidationError('Preencha o e-mail e a senha.');
    }
    await this.#exclusive(async () => {
      if (this.#stopped) throw new AppError('O programa está fechando.', { status: 503, code: 'CLOSING' });
      if (this.#session) throw new AppError('Saia da conta atual antes de entrar em outra.', { status: 409, code: 'ALREADY_SIGNED_IN' });
      const { token, autorizacao: text } = await this.#client.login({
        email, password, installation: this.#installation, computer: os.hostname(),
      });
      const authorization = this.#read(text);
      if (!authorization || typeof token !== 'string') throw new AppError('O servidor deu uma resposta que não pôde ser confirmada. Atualize o programa e tente de novo.', { status: 502, code: 'BAD_AUTHORIZATION' });
      const session = { token, text, authorization, receivedAt: this.#now() };
      await this.#enter(session);
      this.#save(session);
      logger.info('Entrou na conta', { company: authorization.empresa.id });
    });
  }

  /** Sai daqui mesmo sem internet. */
  async logout() {
    await this.#exclusive(async () => {
      if (!this.#session) return;
      const { token } = this.#session;
      await this.#leave();
      logger.info('Saiu da conta');
      // Sem resposta, a sessão fica na lista do site até vencer, mas o código dela já não existe aqui.
      this.#client.logout(token).catch((error) => logger.warn('O servidor não confirmou a saída', { code: error.code }));
    });
  }

  /** Confirma a conta com o servidor. Sem internet, vale a autorização que já temos. */
  renew() {
    this.#renewing ??= this.#renew().finally(() => { this.#renewing = null; });
    return this.#renewing;
  }

  async #renew() {
    const before = this.#session;
    if (!before) return;
    let text;
    let ended = false;
    try {
      ({ autorizacao: text } = await this.#client.renew(before.token));
    } catch (error) {
      ended = error.code === 'SESSAO_ENCERRADA';
      if (!ended) {
        logger.warn('Conta não confirmada agora', { code: error.code });
        return;
      }
    }
    await this.#exclusive(async () => {
      if (this.#stopped || this.#session !== before) return; // saiu ou trocou de conta enquanto o servidor respondia
      if (ended) {
        logger.info('A sessão foi encerrada pelo servidor');
        await this.#leave();
        return;
      }
      const authorization = this.#read(text);
      if (authorization?.empresa.id !== before.authorization.empresa.id) {
        logger.error('O servidor mandou uma autorização que não confere');
        return;
      }
      this.#session = { ...before, text, authorization, receivedAt: this.#now() };
      this.#save(this.#session);
    });
  }

  /** Pergunta à loja de proxies do servidor, em nome de quem está dentro. */
  shop(route, body) {
    return this.#asUser((token) => this.#client.shop(route, body, token));
  }

  /** Pedido de ajuda. Vale também com o plano vencido: é quando mais se precisa. */
  async support({ message } = {}) {
    if (typeof message !== 'string' || message.trim().length < 5) throw new ValidationError('Escreva o que está acontecendo.');
    await this.#asUser((token) => this.#client.support(message.trim(), token));
  }

  async #asUser(ask) {
    this.assertSignedIn();
    const session = this.#session;
    let answer;
    try {
      answer = await ask(session.token);
    } catch (error) {
      if (error.code === 'SESSAO_ENCERRADA') this.renew().catch((reason) => logger.error('Falha ao confirmar a conta', reason)); // é ele que põe para fora
      throw error;
    }
    if (this.#session?.token !== session.token) throw new AppError(BLOCKED.signed_out.message, BLOCKED.signed_out); // trocou de conta no meio
    return answer;
  }

  /** Quem acabou de pagar ou de voltar à internet não precisa esperar a próxima confirmação. */
  async assertCanOpen() {
    if (this.status !== 'active') await this.renew();
    const blocked = BLOCKED[this.status];
    if (blocked) throw new AppError(blocked.message, blocked);
  }

  assertSignedIn() {
    if (!this.#session) throw new AppError(BLOCKED.signed_out.message, BLOCKED.signed_out);
  }

  #read(text) {
    return readAuthorization(text, { publicKey: this.#config.publicKey, installation: this.#installation });
  }

  async #enter(session) {
    await this.#onEnter(session.authorization);
    this.#session = session;
    this.#onReady?.();
  }

  async #leave() {
    this.#session = null; // primeiro: nenhum pedido novo entra enquanto tudo fecha
    try {
      this.#store.clear();
    } finally {
      await this.#onLeave();
    }
  }

  /** Não conseguir guardar (disco cheio) não derruba quem já entrou. */
  #save({ token, text, receivedAt }) {
    try {
      this.#store.save({ token, authorization: text, receivedAt });
    } catch (error) {
      logger.error('Falha ao guardar a sessão', error);
    }
  }

  /** Entrar, sair e ser desconectado acontecem um de cada vez. */
  #exclusive(action) {
    const result = this.#queue.then(action);
    this.#queue = result.catch(() => {});
    return result;
  }
}
