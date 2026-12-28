import { loadProxies, proxyName, refreshProxies } from './proxies.js';
import { $, actionsCell, api, button, cell, replaceRows, showError } from './ui.js';

const REFRESH_MS = 3000;
const STATUS_LABEL = { closed: 'Fechado', opening: 'Abrindo...', open: 'Aberto', closing: 'Fechando...' };

const form = $('form');

let profiles = [];
let lastSnapshot = '';
let editingId = null;
/** Salvar outro campo nunca pode mexer no proxy do perfil. */
let proxyTouched = false;
/** Perfis com um pedido em andamento: evita clique duplo. */
const busy = new Set();

/** Mostra só tipo e endereço: usuário e senha não aparecem na lista. */
function proxyLabel(proxy) {
  if (!proxy) return 'Sem proxy';
  const [, type = '', address] = proxy.match(/^(\w+:\/\/)?(.*)$/s);
  return type + address.split(':').slice(0, 2).join(':');
}

function row(profile) {
  const tr = document.createElement('tr');
  tr.dataset.id = profile.id;
  const status = cell(STATUS_LABEL[profile.status], 'status');
  status.dataset.status = profile.status;

  const isClosed = profile.status === 'closed';
  const waiting = busy.has(profile.id) || ['opening', 'closing'].includes(profile.status);
  const actions = actionsCell(
    isClosed
      ? button('Abrir', 'open', { disabled: waiting, className: 'primary' })
      : button('Fechar', 'close', { disabled: waiting }),
    button('Editar', 'edit'),
    button('Apagar', 'delete', { disabled: waiting || !isClosed, className: 'danger' }),
  );

  tr.append(cell(profile.name, 'name'), cell(proxyLabel(profile.proxy), 'proxy'),
    cell(profile.tags.join(', '), 'tags'), status, actions);
  return tr;
}

function render() {
  const term = $('search').value.trim().toLowerCase();
  const visible = profiles.filter((p) => [p.name, ...p.tags].some((text) => text.toLowerCase().includes(term)));

  replaceRows($('rows'), visible.map(row));

  $('empty').hidden = visible.length > 0;
  $('empty').textContent = profiles.length ? 'Nenhum perfil com essa busca.' : 'Nenhum perfil ainda. Clique em "Novo perfil".';
}

async function refresh() {
  const [list, status] = await Promise.all([api('GET', '/profiles'), api('GET', '/status')]);
  $('summary').textContent = `${status.profiles.total} salvos, ${status.profiles.open} de ${status.maxConcurrentBrowsers} abertos`;
  $('close-all').disabled = list.every((p) => p.status === 'closed');
  const snapshot = JSON.stringify(list);
  if (snapshot === lastSnapshot) return; // nada mudou: não redesenha
  lastSnapshot = snapshot;
  profiles = list;
  render();
}

/** Executa uma ação, mostra o erro se houver e atualiza a lista. */
async function run(action) {
  showError($('message'), null);
  try {
    await action();
    await refresh();
  } catch (error) {
    showError($('message'), error);
  }
}

async function runOnProfile(id, action) {
  if (busy.has(id)) return;
  busy.add(id);
  render();
  await run(action);
  busy.delete(id);
  render();
}

/** Preenche a lista de proxies cadastrados. O atual do perfil vem escolhido. */
async function fillProxyOptions(selectedId) {
  const placeholder = new Option('Nenhum, ou digite abaixo', '');
  const options = (await loadProxies()).map((proxy) => new Option(proxyName(proxy), proxy.id));
  form.elements.proxy_id.replaceChildren(placeholder, ...options);
  form.elements.proxy_id.value = selectedId ?? '';
}

async function openEditor(id) {
  if (id) await refresh(); // a outra tela pode ter acabado de trocar o proxy
  const profile = profiles.find((p) => p.id === id);
  await fillProxyOptions(profile?.proxy_id);
  editingId = profile?.id ?? null;
  $('editor-title').textContent = profile ? 'Editar perfil' : 'Novo perfil';
  form.elements.name.value = profile?.name ?? '';
  form.elements.proxy.value = profile?.proxy ?? ''; // a senha vem escondida; só é enviada se mudar
  proxyTouched = !profile;
  form.elements.tags.value = profile?.tags.join(', ') ?? '';
  form.elements.notes.value = profile?.notes ?? '';
  showError($('form-error'), null);
  $('editor').showModal();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const { name, proxy, proxy_id: proxyId, tags, notes } = form.elements;
  const chosen = proxyId.value ? { proxy_id: proxyId.value } : { proxy: proxy.value.trim() || null };
  const body = { name: name.value, ...(proxyTouched ? chosen : {}), tags: tags.value.split(','), notes: notes.value };
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    if (editingId) await api('PUT', `/profiles/${editingId}`, body);
    else await api('POST', '/profiles', body);
    $('editor').close();
    await run(async () => {});
  } catch (error) {
    showError($('form-error'), error);
  } finally {
    submit.disabled = false;
  }
});

$('rows').addEventListener('click', (event) => {
  const action = event.target.closest('button')?.dataset.action;
  if (!action) return;
  const { id } = event.target.closest('tr').dataset;
  const profile = profiles.find((p) => p.id === id);

  if (action === 'edit') run(() => openEditor(id));
  else if (action === 'delete') {
    if (confirm(`Apagar "${profile.name}"? Os logins e cookies dele também serão apagados. Não tem volta.`)) {
      runOnProfile(id, () => api('DELETE', `/profiles/${id}`));
    }
  } else runOnProfile(id, () => api('POST', `/profiles/${id}/${action}`));
});

$('new').addEventListener('click', () => run(() => openEditor(null)));

// Escolher na lista preenche o campo; digitar no campo desfaz a escolha.
form.elements.proxy_id.addEventListener('change', ({ target }) => {
  form.elements.proxy.value = target.value ? target.selectedOptions[0].text : '';
  proxyTouched = true;
});
form.elements.proxy.addEventListener('input', () => {
  form.elements.proxy_id.value = '';
  proxyTouched = true;
});

let view = 'profiles';
document.querySelector('nav').addEventListener('click', (event) => {
  const next = event.target.closest('button')?.dataset.view;
  if (!next || next === view) return;
  view = next;
  for (const section of document.querySelectorAll('[data-screen]')) section.hidden = section.dataset.screen !== view;
  for (const tab of document.querySelectorAll('nav button')) tab.setAttribute('aria-pressed', String(tab.dataset.view === view));
  if (view === 'proxies') refreshProxies().catch((error) => showError($('proxy-message'), error));
});
$('cancel').addEventListener('click', () => $('editor').close());
$('search').addEventListener('input', render);
$('close-all').addEventListener('click', () => run(() => api('POST', '/browsers/close-all')));

/** Atualiza sozinho: a janela de um perfil pode ser fechada na mão. */
let offline = false;
async function poll() {
  try {
    await refresh();
    if (view === 'proxies') await refreshProxies();
    if (offline) showError($('message'), null);
    offline = false;
  } catch (error) {
    offline = true;
    showError($('message'), error);
  }
  setTimeout(poll, REFRESH_MS);
}
poll();
