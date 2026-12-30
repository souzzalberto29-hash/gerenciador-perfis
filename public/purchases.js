import { loadProxies, refreshProxies } from './proxies.js';
import { openSupport } from './support.js';
import { $, api, onSubmit, showError } from './ui.js';

const PIX_POLL_MS = 4000;
const WARN_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const KINDS = { ipv4: 'IPv4', isp: 'ISP' };
const USES = { ipv4: 'para perfis de apoio', isp: 'para perfis principais' };
const SVG = 'http://www.w3.org/2000/svg';

const form = $('buy-form');
const money = (cents) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const day = (iso) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
let catalog = null;
/** id -> nome, dos perfis oferecidos */
let profileNames = new Map();
/** O Pix na tela. Trocar ou fechar encerra a espera do anterior. */
let waiting = null;

const STATUS_TEXT = {
  pending: 'Esperando o pagamento. Pode fechar esta janela: a compra continua sozinha.',
  paid: 'Pagamento recebido. Preparando a proxy, leva cerca de um minuto.',
  late: 'Pagamento confirmado. Tivemos um problema na hora da entrega, e ela será feita sozinha assim que for resolvido. Você não precisa pagar de novo e pode fechar esta janela.',
  review: 'Pagamento recebido, mas a entrega está em análise. Já fomos avisados e vamos resolver.',
  expired: 'Este Pix venceu. Feche e gere outro.',
};

/** Botão de comprar, compras em andamento e avisos de vencimento. Não espera a internet. */
export async function refreshPurchases() {
  const { on_sale: onSale, orders } = await api('GET', '/purchases');
  $('buy-proxy').hidden = !onSale;
  $('orders').hidden = !orders.length;
  $('orders').textContent = orders.map((order) => `${order.renewal ? 'Renovação' : 'Compra'} de proxy ${KINDS[order.kind]} ${order.country}: `
    + (order.status === 'review' ? 'em análise. Já fomos avisados e vamos resolver.'
      : order.late ? `paga. Tivemos um problema na hora, e ela ${order.renewal ? 'será feita' : 'chega aqui'} sozinha. Não precisa pagar de novo.`
        : 'paga, sendo preparada.')).join(' ');
  const limit = Date.now() + WARN_DAYS * DAY_MS;
  const proxies = await loadProxies();
  const expired = proxies.filter(({ purchase, profiles }) => purchase?.expired && profiles.length);
  const expiring = proxies.filter(({ purchase }) => purchase && !purchase.expired && Date.parse(purchase.expires_at) <= limit);
  const text = expiring.map((proxy) => `A proxy ${proxy.host}${proxy.profiles.length ? `, do perfil ${proxy.profiles[0].name},` : ''} vence em ${day(proxy.purchase.expires_at)}.`);
  if (expiring.length) text.push('Para não perder o IP, clique em Renovar na tela Proxies.');
  text.push(...expired.map(({ host, profiles, purchase }) => `A proxy ${host}, do perfil ${profiles[0].name}, venceu em ${day(purchase.expires_at)}, e o IP não volta. Compre outra na tela Proxies e troque no perfil.`));
  for (const id of ['expiring', 'expiring-proxies']) {
    $(id).hidden = !text.length;
    $(id).textContent = text.join(' ');
  }
}

function fillCountries() {
  const { kind, country } = form.elements;
  const before = country.value;
  const { countries } = catalog.kinds.find((k) => k.kind === kind.value);
  country.replaceChildren(...countries.map(({ id, name }) => new Option(name, id)));
  if (countries.some(({ id }) => id === before)) country.value = before;
}

async function openBuy() {
  showError($('proxy-message'), null);
  $('buy-proxy').disabled = true;
  try {
    const [offers, profiles] = await Promise.all([api('GET', '/purchases/catalog'), api('GET', '/profiles')]);
    if (!offers.on_sale) throw new Error('A compra de proxies está indisponível agora.');
    catalog = offers;
    const { kind, profile } = form.elements;
    kind.replaceChildren(...offers.kinds.map((k) => new Option(`${KINDS[k.kind]}, ${money(k.price_cents)} por 30 dias (${USES[k.kind]})`, k.kind)));
    profile.replaceChildren(new Option('Escolher depois', ''),
      ...profiles.map((p) => new Option(p.proxy ? `${p.name} (troca o proxy atual)` : p.name, p.id)));
    profileNames = new Map(profiles.map((p) => [p.id, p.name]));
    fillCountries();
    showError($('buy-error'), null);
    $('buy-help').hidden = true;
    $('buy').showModal();
  } catch (error) {
    showError($('proxy-message'), error);
  } finally {
    $('buy-proxy').disabled = false;
  }
}

function drawQr({ size, path }) {
  const margin = 3;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `${-margin} ${-margin} ${size + 2 * margin} ${size + 2 * margin}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR Code do Pix');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const shape = document.createElementNS(SVG, 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}

function showStatus(order, profileName) {
  $('pix-status').textContent = STATUS_TEXT[order.status === 'paid' && order.late ? 'late' : order.status]
    ?? (order.renewal ? 'Pronto! A proxy foi renovada, com o mesmo IP.' : `Pronto! A proxy já está na sua lista${profileName ? ` e no perfil ${profileName}` : ''}.`);
  $('pix-status').className = order.status === 'delivered' ? 'good' : '';
  $('pix-pay').hidden = order.status !== 'pending';
}

function showPix(pix, profileName = '') {
  $('pix-title').textContent = `${pix.renewal ? 'Renovar' : 'Comprar'} proxy ${KINDS[pix.kind]} ${pix.country}`;
  $('pix-amount').textContent = money(pix.amount_cents);
  $('pix-qr').replaceChildren(drawQr(pix.qr));
  $('pix-code').value = pix.code;
  $('pix-copy').textContent = 'Copiar código';
  showStatus(pix, profileName);
  if (!$('pix').open) $('pix').showModal();
  const mine = Symbol(pix.id);
  waiting = mine;
  const ask = async () => {
    if (waiting !== mine) return;
    let order = null;
    try {
      order = await api('GET', `/purchases/${pix.id}`);
    } catch {
      // Sem internet por um instante: o servidor continua conferindo, e a próxima pergunta mostra.
    }
    if (waiting !== mine) return;
    if (order) showStatus(order, profileName);
    if (order && !['pending', 'paid'].includes(order.status)) {
      await Promise.all([refreshPurchases(), refreshProxies()]).catch(() => {}); // a tela atualiza sozinha depois
      return;
    }
    setTimeout(ask, PIX_POLL_MS);
  };
  setTimeout(ask, PIX_POLL_MS);
}

/** Gera o Pix para manter o mesmo IP e mostra na tela. */
export const renewProxy = async (id) => showPix(await api('POST', `/proxies/${id}/renew`));

onSubmit(form, async () => {
  const { kind, country, profile } = form.elements;
  $('buy-help').hidden = true;
  const pix = await api('POST', '/purchases', { kind: kind.value, country: country.value, profile_id: profile.value || null })
    .catch((error) => {
      $('buy-help').hidden = false;
      throw error;
    });
  const chosen = profile.value ? profileNames.get(profile.value) : '';
  $('buy').close();
  showPix(pix, chosen);
});
form.elements.kind.addEventListener('change', fillCountries);
$('buy-proxy').addEventListener('click', openBuy);
$('buy-help').addEventListener('click', () => {
  const { kind, country } = form.elements;
  $('buy').close();
  openSupport(`Não consegui comprar uma proxy ${KINDS[kind.value]} (${country.value}). Apareceu: "${$('buy-error').textContent}"`);
});
$('pix-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('pix-code').value);
  } catch {
    $('pix-code').select();
    document.execCommand('copy');
  }
  $('pix-copy').textContent = 'Copiado';
});
$('pix-close').addEventListener('click', () => $('pix').close());
$('pix').addEventListener('close', () => { waiting = null; });
$('proxy-rows').addEventListener('click', async ({ target }) => {
  if (target.closest('button')?.dataset.action !== 'renew') return;
  const { id } = target.closest('tr').dataset;
  showError($('proxy-message'), null);
  try {
    await renewProxy(id);
  } catch (error) {
    showError($('proxy-message'), error);
  }
});
