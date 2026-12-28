const REFRESH_MS = 3000;
const STATUS_LABEL = { closed: 'Fechado', opening: 'Abrindo...', open: 'Aberto', closing: 'Fechando...' };

const $ = (id) => document.getElementById(id);
const form = $('form');

let profiles = [];
let lastSnapshot = '';
let editingId = null;
/** Perfis com um pedido em andamento: evita clique duplo. */
const busy = new Set();

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Sem conexão com o servidor. Confira se o npm start está rodando.');
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error.message);
  return data;
}

function showError(element, error) {
  element.textContent = error?.message ?? '';
  element.hidden = !error;
}

/** Mostra só tipo e endereço: usuário e senha não aparecem na lista. */
function proxyLabel(proxy) {
  if (!proxy) return 'Sem proxy';
  const [, type = '', address] = proxy.match(/^(\w+:\/\/)?(.*)$/s);
  return type + address.split(':').slice(0, 2).join(':');
}

function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text; // nunca innerHTML: nomes e tags são texto livre
  td.className = className;
  return td;
}

function button(label, action, { disabled = false, className = '' } = {}) {
  const el = document.createElement('button');
  Object.assign(el, { type: 'button', textContent: label, disabled, className });
  el.dataset.action = action;
  return el;
}

function row(profile) {
  const tr = document.createElement('tr');
  tr.dataset.id = profile.id;
  const status = cell(STATUS_LABEL[profile.status], 'status');
  status.dataset.status = profile.status;

  const isClosed = profile.status === 'closed';
  const waiting = busy.has(profile.id) || ['opening', 'closing'].includes(profile.status);
  const actions = document.createElement('td');
  const group = document.createElement('div');
  group.className = 'actions';
  group.append(
    isClosed
      ? button('Abrir', 'open', { disabled: waiting, className: 'primary' })
      : button('Fechar', 'close', { disabled: waiting }),
    button('Editar', 'edit'),
    button('Apagar', 'delete', { disabled: waiting || !isClosed, className: 'danger' }),
  );
  actions.append(group);

  tr.append(cell(profile.name, 'name'), cell(proxyLabel(profile.proxy), 'proxy'),
    cell(profile.tags.join(', '), 'tags'), status, actions);
  return tr;
}

function render() {
  const term = $('search').value.trim().toLowerCase();
  const visible = profiles.filter((p) => [p.name, ...p.tags].some((text) => text.toLowerCase().includes(term)));

  // Redesenhar troca os botões: devolve o foco para quem usa teclado.
  const focused = document.activeElement?.closest('#rows button');
  const focusKey = focused && [focused.closest('tr').dataset.id, focused.dataset.action];
  $('rows').replaceChildren(...visible.map(row));
  if (focusKey) $('rows').querySelector(`tr[data-id="${focusKey[0]}"] [data-action="${focusKey[1]}"]`)?.focus();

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

function openEditor(profile) {
  editingId = profile?.id ?? null;
  $('editor-title').textContent = profile ? 'Editar perfil' : 'Novo perfil';
  form.elements.name.value = profile?.name ?? '';
  form.elements.proxy.value = profile?.proxy ?? '';
  form.elements.tags.value = profile?.tags.join(', ') ?? '';
  form.elements.notes.value = profile?.notes ?? '';
  showError($('form-error'), null);
  $('editor').showModal();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const { name, proxy, tags, notes } = form.elements;
  const body = { name: name.value, proxy: proxy.value.trim() || null, tags: tags.value.split(','), notes: notes.value };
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

  if (action === 'edit') openEditor(profile);
  else if (action === 'delete') {
    if (confirm(`Apagar "${profile.name}"? Os logins e cookies dele também serão apagados. Não tem volta.`)) {
      runOnProfile(id, () => api('DELETE', `/profiles/${id}`));
    }
  } else runOnProfile(id, () => api('POST', `/profiles/${id}/${action}`));
});

$('new').addEventListener('click', () => openEditor(null));
$('cancel').addEventListener('click', () => $('editor').close());
$('search').addEventListener('input', render);
$('close-all').addEventListener('click', () => run(() => api('POST', '/browsers/close-all')));

/** Atualiza sozinho: a janela de um perfil pode ser fechada na mão. */
let offline = false;
async function poll() {
  try {
    await refresh();
    if (offline) showError($('message'), null);
    offline = false;
  } catch (error) {
    offline = true;
    showError($('message'), error);
  }
  setTimeout(poll, REFRESH_MS);
}
poll();
