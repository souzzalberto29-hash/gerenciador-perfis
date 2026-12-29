import { AppError, ConflictError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

const SYNC_EVERY_MS = 15 * 60 * 1000;
/** Com a tela aberta: o normal, e enquanto uma compra paga não chega. */
const STALE_MS = 60 * 1000;
const STALE_WAITING_MS = 10 * 1000;

const KINDS = { ipv4: 'IPv4', isp: 'ISP' };
const STATUS = { pendente: 'pending', paga: 'paid', entregue: 'delivered', em_analise: 'review', expirada: 'expired' };

const toOrder = (c) => ({
  id: c.id, renewal: c.finalidade === 'renovacao', kind: c.tipo, country: c.pais, status: STATUS[c.situacao] ?? 'review',
  late: Boolean(c.atrasou), amount_cents: c.valor_centavos, expires_at: c.expira_em, created_at: c.criada_em,
});
const toPix = (c) => ({ ...toOrder(c), code: c.copia_e_cola, qr: { size: c.qr.tamanho, path: c.qr.desenho } });

/**
 * Compra de proxies. Preço, Pix e entrega são do nosso servidor: daqui só saem o tipo, o país e a
 * proxy a renovar. A proxy entregue entra no cadastro de sempre, no perfil escolhido.
 */
export class PurchaseService {
  #db;
  #store;
  #profiles;
  #shop;
  #sql;
  #onSale = false;
  #orders = [];
  #syncedAt = 0;
  #syncing = null;
  #timer = null;
  #stopped = false;

  /** @param {{ shop?: (route: string, body: object) => Promise<object> }} options sem login não há `shop`, nem compra */
  constructor({ db, proxyStore, profileManager, shop }) {
    this.#db = db;
    this.#store = proxyStore;
    this.#profiles = profileManager;
    this.#shop = shop;
    this.#sql = {
      byId: db.prepare('SELECT * FROM purchases WHERE id = ?'),
      byProxy: db.prepare('SELECT * FROM purchases WHERE proxy_id = ?'),
      insert: db.prepare(`
        INSERT INTO purchases (id, proxy_id, kind, country, expires_at, late_since) VALUES (@id, @proxyId, @kind, @country, @expiresAt, @lateSince)
        ON CONFLICT (proxy_id) DO UPDATE SET id = excluded.id, expires_at = excluded.expires_at, late_since = excluded.late_since, expired = 0
      `),
      update: db.prepare('UPDATE purchases SET expires_at = @expiresAt, expired = @expired WHERE id = @id'),
      saveOrder: db.prepare('INSERT INTO purchase_orders (id, profile_id) VALUES (?, ?)'),
      order: db.prepare('SELECT profile_id FROM purchase_orders WHERE id = ?').pluck(),
      deleteOrder: db.prepare('DELETE FROM purchase_orders WHERE id = ?'),
    };
  }

  /** Busca o que foi pago com o programa fechado, ou comprado em outro computador da mesma conta. */
  start() {
    if (!this.#shop || this.#stopped) return;
    this.#syncQuietly();
    this.#timer = setInterval(() => this.#syncQuietly(), SYNC_EVERY_MS);
  }

  /** Não espera o servidor: depois disto, nenhuma resposta que chegar toca no banco (veja #ask). */
  stop() {
    this.#stopped = true;
    clearInterval(this.#timer);
  }

  /** Não espera a internet: devolve o que já sabe e atualiza por trás. */
  describe() {
    const limit = this.#orders.some((order) => order.status === 'paid') ? STALE_WAITING_MS : STALE_MS;
    if (Date.now() - this.#syncedAt > limit) this.#syncQuietly();
    return { on_sale: this.#onSale, orders: this.#orders };
  }

  async catalog() {
    const { a_venda: onSale, tipos } = await this.#ask('loja', {});
    return {
      on_sale: onSale,
      kinds: tipos.map((t) => ({ kind: t.tipo, price_cents: t.brl_centavos, countries: t.paises.map(({ id, nome }) => ({ id, name: nome })) })),
    };
  }

  /** @returns o Pix a pagar. `profile_id` é opcional: sem ele, a proxy só entra na lista. */
  async buy({ kind, country, profile_id: profileId } = {}) {
    if (profileId) this.#profiles.getProfileById(profileId); // lança se não existir
    const charge = await this.#ask('comprar', { tipo: kind, pais: country });
    try {
      if (profileId) this.#sql.saveOrder.run(charge.id, profileId);
    } catch (error) {
      // O perfil foi apagado enquanto o Pix saía. A compra vale: a proxy só não entra em nenhum perfil.
      logger.warn('A compra ficou sem perfil', { order: charge.id, code: error.code });
    }
    logger.info('Pix gerado', { order: charge.id });
    return toPix(charge);
  }

  /** O Pix para manter o mesmo IP. */
  async renew(proxyId) {
    this.#store.get(proxyId);
    const purchase = this.#sql.byProxy.get(proxyId);
    if (!purchase) throw new ConflictError('Este proxy não foi comprado aqui.', 'NOT_PURCHASED');
    return toPix(await this.#ask('renovar', { proxy: purchase.id }));
  }

  /** Quando a resposta diz "delivered", a proxy já está no cadastro daqui. */
  async order(id) {
    const order = toOrder(await this.#ask('situacao', { cobranca: id }));
    if (order.status === 'expired') this.#sql.deleteOrder.run(id);
    else if (order.status !== 'pending') await this.#sync();
    return order;
  }

  async #ask(route, body) {
    if (!this.#shop) throw new NotFoundError('A compra de proxies precisa de uma conta.');
    const answer = await this.#shop(`proxies/${route}`, body);
    if (this.#stopped) throw new AppError('O programa está encerrando', { status: 503, code: 'SHUTTING_DOWN' });
    return answer;
  }

  #syncQuietly() {
    if (!this.#shop) return;
    this.#syncedAt = Date.now(); // antes: sem internet, a tela não pergunta sem parar
    this.#sync().catch((error) => logger.warn('Proxies compradas não conferidas agora', { code: error.code ?? error.message }));
  }

  /** Um por vez. Quem chega no meio espera uma rodada nova: a atual pode ter perguntado antes da entrega. */
  #sync() {
    const run = (this.#syncing ?? Promise.resolve()).catch(() => {}).then(() => this.#syncOnce());
    this.#syncing = run;
    return run;
  }

  async #syncOnce() {
    if (this.#stopped) return;
    this.#syncedAt = Date.now();
    const { a_venda: onSale, proxies, compras } = await this.#ask('minhas', {});
    this.#onSale = onSale;
    this.#orders = compras.map(toOrder);
    for (const proxy of proxies) {
      if (this.#sql.byId.get(proxy.id)) {
        this.#sql.update.run({ id: proxy.id, expiresAt: proxy.vence_em, expired: proxy.situacao === 'vencida' ? 1 : 0 });
      } else if (proxy.situacao === 'pronta') {
        this.#receive(proxy, await this.#ask('acesso', { proxy: proxy.id }));
      }
    }
  }

  #receive({ id, cobranca, tipo: kind, pais: country, vence_em: expiresAt, atrasou_desde: lateSince = null }, { tipo: type, ip: host, porta: port, usuario: username, senha: password }) {
    this.#db.transaction(() => {
      const proxyId = this.#store.receive({ type, host, port, username, password }, `${KINDS[kind] ?? kind} ${country}`);
      this.#sql.insert.run({ id, proxyId, kind, country, expiresAt, lateSince });
      const profileId = this.#sql.order.get(cobranca);
      if (!profileId) return;
      this.#sql.deleteOrder.run(cobranca);
      try {
        this.#profiles.updateProfile(profileId, { proxy_id: proxyId });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        logger.warn('A proxy comprada chegou, mas não entrou no perfil escolhido', { profile: profileId, code: error.code });
      }
    })();
    logger.info('Proxy comprada recebida', { purchase: id });
  }
}
