import { refreshBackup } from './backup.js';
import { FINGERPRINT, offerDownload } from './engineDownload.js';
import { engineChange, engineName, fillEngine } from './engineField.js';
import { loadProxies, proxyName, refreshProxies, showProxiesDown } from './proxies.js';
import { refreshPurchases, renewProxy } from './purchases.js';
import { fillRegion, openProfile, readRegion } from './regionField.js';
import { askSharedIp } from './sharedIpDialog.js';
import { $, actionsCell, api, button, cell, icon, onSubmit, replaceRows, showError, splitTags } from './ui.js';

const REFRESH_MS = 3000;
const STATUS_LABEL = { closed: 'Fechado', opening: 'Abrindo...', open: 'Aberto', closing: 'Fechando...' };

const NO_GROUP = 'Sem grupo';
const countryNames = new Intl.DisplayNames('pt-BR', { type: 'region' });

const form = $('form');

let profiles = [];
let trash = [];
let lastSnapshot = '';
let editingId = null;
/** Salvar outro campo nunca pode mexer no proxy do perfil. */
let proxyTouched = false;
/** Os proxies oferecidos no formulário, com os perfis que usam cada um. */
let editorProxies = [];
/** Perfis com um pedido em andamento: evita clique duplo. */
const busy = new Set();
/** Ids marcados. Valem entre páginas e filtros. */
const selected = new Set();
/** 'profiles', 'groups', 'tags' ou 'trash' */
let tab = 'profiles';
/** null = todos; '' = sem grupo */
let groupFilter = null;
let tagFilter = null;
let page = 0;
let menuId = null;
let bulkRunning = false;
/** Situação do navegador extra. Só o atraso interessa aqui: se ele for atualizado agora, o aviso some na próxima vez que o programa abrir. */
let engineInfo = null;

/** Mostra só tipo e endereço: usuário e senha não aparecem na lista. */
function proxyLabel(proxy) {
  if (!proxy) return 'Sem proxy';
  const [, type = '', address] = proxy.match(/^(\w+:\/\/)?(.*)$/s);
  return type + address.split(':').slice(0, 2).join(':');
}

function twoLines(className, first, second, secondClass = 'muted') {
  const td = cell('', className);
  for (const [text, name] of [[first, ''], [second, secondClass]]) {
    if (!text) continue;
    const line = document.createElement('div');
    line.textContent = text;
    line.className = name;
    td.append(line);
  }
  return td;
}

function pickCell(profile) {
  const td = cell('', 'pick');
  const box = document.createElement('input');
  Object.assign(box, { type: 'checkbox', checked: selected.has(profile.id) });
  box.dataset.action = 'select';
  // Só o número: o nome já está na linha, e é texto livre.
  box.setAttribute('aria-label', `Selecionar o número ${profile.number}`);
  td.append(box);
  return td;
}

function nameCell(profile) {
  const td = twoLines('name', profile.name, profile.tags.join(', '));
  const outdated = profile.engine === FINGERPRINT && engineInfo.outdated;
  const line = document.createElement('div');
  line.className = outdated ? 'engine bad' : 'engine muted';
  line.textContent = engineName(profile.engine) + (outdated ? ', muito atrasado' : '');
  td.append(line);
  return td;
}

function exitCell(profile) {
  const country = profile.last_country && `${profile.last_country} - ${countryNames.of(profile.last_country)}`;
  const td = twoLines('exit', profile.last_ip, country);
  const proxy = document.createElement('div');
  proxy.className = 'proxy muted';
  proxy.textContent = proxyLabel(profile.proxy);
  td.append(proxy);
  return td;
}

function dateCell(at) {
  if (!at) return cell('Nunca', 'opened muted');
  const date = new Date(at);
  return twoLines('opened', date.toLocaleDateString('pt-BR'), date.toLocaleTimeString('pt-BR'));
}

const isClosed = (profile) => profile.status === 'closed';
const find = (id) => profiles.find((p) => p.id === id);
const isWaiting = (profile) => busy.has(profile.id) || ['opening', 'closing'].includes(profile.status);

function row(profile) {
  const tr = document.createElement('tr');
  tr.dataset.id = profile.id;
  const status = cell('', 'status');
  const badge = document.createElement('span');
  badge.textContent = STATUS_LABEL[profile.status];
  badge.dataset.status = profile.status;
  status.append(badge);

  const disabled = isWaiting(profile);
  const toggle = profile.status === 'closed'
    ? button('Abrir', 'open', { disabled, className: 'primary' })
    : button('Fechar', 'close', { disabled });
  toggle.prepend(icon(profile.status === 'closed' ? 'play' : 'close'), ' ');
  const more = button('', 'menu', { className: 'square plain' });
  more.setAttribute('aria-label', 'Mais opções');
  more.append(icon('more'));
  const operation = actionsCell(toggle, more);
  operation.className = 'operation';

  const id = cell(profile.id.slice(0, 8), 'id muted');
  id.title = profile.id;
  tr.append(pickCell(profile), cell(profile.number, 'number'), id, cell(profile.group_name || '-', 'group'),
    nameCell(profile), exitCell(profile), dateCell(profile.last_opened_at), status, operation);
  return tr;
}

function filteredProfiles() {
  const term = $('search').value.trim().toLowerCase();
  return profiles.filter((p) => (groupFilter === null || p.group_name === groupFilter)
    && (tagFilter === null || p.tags.includes(tagFilter))
    && [p.name, String(p.number), p.last_ip ?? '', ...p.tags].some((text) => text.toLowerCase().includes(term)));
}

/** Página atual. Corrige o número se a lista encolheu. */
function currentPage(found) {
  const size = Number($('page-size').value);
  const pages = Math.max(1, Math.ceil(found.length / size));
  page = Math.min(page, pages - 1);
  return { pages, visible: found.slice(page * size, (page + 1) * size) };
}

const byText = (a, b) => a.localeCompare(b, 'pt-BR', { numeric: true });

function renderGroupOptions() {
  const names = [...new Set(profiles.map((p) => p.group_name).filter(Boolean))].sort(byText);
  if (groupFilter && !names.includes(groupFilter)) groupFilter = null;
  // O valor leva um prefixo para "todos" e "sem grupo" não se confundirem com um nome.
  const options = [new Option('Todos os grupos', 'all'), new Option(NO_GROUP, 'g:'), ...names.map((name) => new Option(name, `g:${name}`))];
  $('group-filter').replaceChildren(...options);
  $('group-filter').value = groupFilter === null ? 'all' : `g:${groupFilter}`;
  $('group-names').replaceChildren(...names.map((name) => new Option(name)));
}

function renderToolbar(visible) {
  const chosen = profiles.filter((p) => selected.has(p.id));
  $('selected').textContent = chosen.length ? `${chosen.length} selecionado${chosen.length > 1 ? 's' : ''}` : '';
  $('bulk-open').disabled = bulkRunning || !chosen.some((p) => p.status === 'closed');
  $('bulk-close').disabled = bulkRunning || !chosen.some((p) => p.status === 'open');
  $('bulk-group').disabled = bulkRunning || !chosen.length;
  $('bulk-delete').disabled = bulkRunning || !chosen.some((p) => p.status === 'closed');
  const marked = visible.filter((p) => selected.has(p.id)).length;
  $('select-all').checked = marked > 0 && marked === visible.length;
  $('select-all').indeterminate = marked > 0 && marked < visible.length;
}

/** Abas Grupos e Tags: quantos perfis em cada um. */
function renderSummary() {
  const isGroups = tab === 'groups';
  const counts = new Map();
  for (const p of profiles) {
    for (const key of isGroups ? [p.group_name] : p.tags) {
      const count = counts.get(key) ?? { total: 0, open: 0 };
      count.total += 1;
      if (p.status !== 'closed') count.open += 1;
      counts.set(key, count);
    }
  }
  $('summary-kind').textContent = isGroups ? 'Grupo' : 'Tag';
  replaceRows($('summary-rows'), [...counts].sort(([a], [b]) => byText(a, b)).map(([key, count]) => {
    const tr = document.createElement('tr');
    tr.dataset.id = key;
    const operation = actionsCell(button('Ver perfis', 'show'));
    operation.className = 'operation';
    tr.append(cell(key || NO_GROUP, 'name'), cell(count.total, ''), cell(count.open, ''), operation);
    return tr;
  }));
  $('summary-empty').hidden = counts.size > 0;
  $('summary-empty').textContent = isGroups ? 'Nenhum grupo ainda.' : 'Nenhuma tag ainda.';
}

function trashRow(profile) {
  const tr = document.createElement('tr');
  tr.dataset.id = profile.id;
  const days = Math.max(0, Math.ceil((Date.parse(profile.expires_at) - Date.now()) / 86400000));
  const disabled = bulkRunning || busy.has(profile.id);
  const operation = actionsCell(
    button('Restaurar', 'restore', { disabled, className: 'primary' }),
    button('Apagar de vez', 'delete', { disabled, className: 'danger' }),
  );
  operation.className = 'operation';
  tr.append(cell(profile.number, 'number'), cell(profile.group_name || '-', 'group'),
    twoLines('name', profile.name, profile.tags.join(', ')), dateCell(profile.deleted_at),
    cell(days === 1 ? '1 dia' : `${days} dias`, ''), operation);
  return tr;
}

function renderTrash() {
  replaceRows($('trash-rows'), trash.map(trashRow));
  $('trash-empty').hidden = trash.length > 0;
  $('empty-trash').disabled = bulkRunning || !trash.length;
}

/** O perfil pode abrir ou fechar com o menu dele aberto. */
function updateMenu() {
  const profile = find(menuId);
  $('row-menu').querySelector('[data-action="delete"]').disabled = !profile || !isClosed(profile) || isWaiting(profile);
}

function render() {
  updateMenu();
  for (const el of document.querySelectorAll('[data-tab]')) el.setAttribute('aria-pressed', String(el.dataset.tab === tab));
  const panel = ['groups', 'tags'].includes(tab) ? 'summary' : tab;
  for (const el of document.querySelectorAll('[data-panel]')) el.hidden = el.dataset.panel !== panel;
  if (tab === 'trash') return renderTrash();
  if (tab !== 'profiles') return renderSummary();

  renderGroupOptions();
  const found = filteredProfiles();
  const { pages, visible } = currentPage(found);
  replaceRows($('rows'), visible.map(row));
  renderToolbar(visible);
  $('clear-tag').hidden = tagFilter === null;
  $('clear-tag').textContent = `Tag: ${tagFilter} ×`;
  $('found').textContent = `Total: ${found.length}`;
  $('page').textContent = `${page + 1} / ${pages}`;
  $('previous').disabled = page === 0;
  $('next').disabled = page >= pages - 1;
  $('empty').hidden = found.length > 0;
  $('empty').textContent = profiles.length ? 'Nenhum perfil com essa busca.' : 'Nenhum perfil ainda. Clique em "Novo perfil".';
}

async function refresh() {
  engineInfo ??= await api('GET', '/engine');
  const [list, status, trashed] = await Promise.all([api('GET', '/profiles'), api('GET', '/status'), api('GET', '/trash')]);
  $('total').textContent = status.profiles.total;
  $('summary').textContent = `${status.profiles.open} de ${status.maxConcurrentBrowsers}`;
  $('memory').textContent = `${Math.round((100 * status.memory.systemUsedMb) / status.memory.systemTotalMb)}%`;
  showProxiesDown(status.proxies_down);
  $('close-all').disabled = list.every((p) => p.status === 'closed');
  const snapshot = JSON.stringify([list, trashed]);
  if (snapshot === lastSnapshot) return; // nada mudou: não redesenha
  lastSnapshot = snapshot;
  profiles = list;
  trash = trashed;
  const ids = new Set(list.map((p) => p.id));
  for (const id of selected) if (!ids.has(id)) selected.delete(id);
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

/** Abre o perfil. Se o proxy comprado parou no fim do prazo, oferece renovar ali mesmo. */
async function openOrRenew(profile, questions) {
  try {
    await openProfile(profile, questions);
  } catch (error) {
    if (error.code !== 'PROXY_RENEW' || !confirm(`${profile.name}: ${error.message} Renovar agora, por Pix?`)) throw error;
    await renewProxy(profile.proxy_id);
  }
}

/** IP repetido, abrindo um perfil só: dá para ir direto trocar o proxy. */
async function askShared(profile, error) {
  const answer = await askSharedIp(profile.name, error.message, { blocked: error.code === 'IP_SHARED_BLOCKED' });
  if (answer === 'change') await openEditor(profile.id);
  return answer === 'open';
}

/** Um por vez: abrir vários juntos sobrecarrega o PC. Um erro não impede os outros. */
function runOnSelected(accepts, action) {
  return runOnMany(profiles.filter((p) => selected.has(p.id) && accepts(p)), action);
}

async function runOnMany(list, action) {
  const targets = list.filter((p) => !busy.has(p.id));
  const failures = [];
  bulkRunning = true;
  for (const profile of targets) {
    busy.add(profile.id);
    render();
    try {
      await action(profile);
    } catch (error) {
      failures.push(`${profile.name}: ${error.message}`);
    }
    busy.delete(profile.id);
    await refresh().catch(() => {}); // sem conexão: o aviso vem da atualização automática
  }
  bulkRunning = false;
  render();
  const rest = failures.length > 3 ? ` (e mais ${failures.length - 3})` : '';
  showError($('message'), failures.length ? new Error(failures.slice(0, 3).join(' | ') + rest) : null);
}

const PROXY_ADVICE = 'Recomendamos comprar um proxy para cada perfil. Temos a melhor ferramenta do mercado e, com vários testes, '
  + 'descobrimos que usar proxies diferentes de um perfil para o outro ajuda a manter mais segurança nas suas contas.';

/** Aparece quando o perfil está sem proxy ou divide o proxy com outro. */
function renderProxyAdvice() {
  const { proxy_id: chosen, proxy: typed } = form.elements;
  const shared = editorProxies.find(({ id }) => id === chosen.value)?.profiles.some(({ id }) => id !== editingId) ?? false;
  $('proxy-advice').hidden = !shared && Boolean(chosen.value || typed.value.trim());
  $('proxy-advice-title').textContent = shared
    ? 'IP repetido: este proxy já está em outro perfil. Os sites podem ligar os dois.'
    : 'Perfil sem proxy: ele sai pelo IP deste PC. Use 1 proxy para cada perfil.';
  $('proxy-advice-text').textContent = PROXY_ADVICE;
}

/** Preenche a lista de proxies cadastrados. O atual do perfil vem escolhido. */
async function fillProxyOptions(selectedId) {
  const placeholder = new Option('Nenhum, ou digite abaixo', '');
  editorProxies = await loadProxies();
  const options = editorProxies.map((proxy) => new Option(proxyName(proxy), proxy.id));
  form.elements.proxy_id.replaceChildren(placeholder, ...options);
  form.elements.proxy_id.value = selectedId ?? '';
}

async function openEditor(id) {
  if (id) await refresh(); // a outra tela pode ter acabado de trocar o proxy
  const profile = profiles.find((p) => p.id === id);
  await fillProxyOptions(profile?.proxy_id);
  await fillEngine(profile);
  editingId = profile?.id ?? null;
  $('editor-title').textContent = profile ? 'Editar perfil' : 'Novo perfil';
  form.elements.name.value = profile?.name ?? '';
  form.elements.proxy.value = profile?.proxy ?? ''; // a senha vem escondida; só é enviada se mudar
  proxyTouched = !profile;
  renderProxyAdvice();
  form.elements.tags.value = profile?.tags.join(', ') ?? '';
  form.elements.group_name.value = profile?.group_name ?? groupFilter ?? '';
  form.elements.notes.value = profile?.notes ?? '';
  fillRegion(form, profile?.fingerprint_config);
  showError($('form-error'), null);
  $('editor').showModal();
  form.querySelector('.scroll').scrollTop = 0;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const { name, proxy, proxy_id: proxyId, tags, group_name: group, notes } = form.elements;
  const chosen = proxyId.value ? { proxy_id: proxyId.value } : { proxy: proxy.value.trim() || null };
  const body = {
    name: name.value, ...(proxyTouched ? chosen : {}), tags: splitTags(tags.value), group_name: group.value, notes: notes.value,
    ...engineChange(), ...readRegion(form),
  };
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

/** Um menu só, fora da tabela: assim ele continua aberto quando a lista se atualiza. */
function openMenu(target, profile) {
  const menu = $('row-menu');
  menuId = profile.id;
  updateMenu();
  menu.showPopover();
  const box = target.getBoundingClientRect();
  menu.style.left = `${Math.max(8, box.right - menu.offsetWidth)}px`;
  menu.style.top = `${Math.min(box.bottom + 4, window.innerHeight - menu.offsetHeight - 8)}px`;
  menu.querySelector('button').focus();
}

$('rows').addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const { id } = target.closest('tr').dataset;
  const { action } = target.dataset;
  if (action === 'select') {
    if (target.checked) selected.add(id);
    else selected.delete(id);
    render();
  } else if (action === 'menu') openMenu(target, find(id));
  else runOnProfile(id, () => (action === 'open' ? openOrRenew(find(id), { askDownload: offerDownload, askShared }) : api('POST', `/profiles/${id}/${action}`)));
});

$('row-menu').addEventListener('click', (event) => {
  const action = event.target.closest('button')?.dataset.action;
  if (!action) return;
  $('row-menu').hidePopover();
  const profile = find(menuId);
  if (!profile) return;
  if (action === 'edit') run(() => openEditor(profile.id));
  else if (confirm(`Mandar "${profile.name}" para a lixeira? Os logins ficam guardados por 30 dias.`)) {
    runOnProfile(profile.id, () => api('DELETE', `/profiles/${profile.id}`));
  }
});

$('select-all').addEventListener('change', ({ target }) => {
  for (const { id } of currentPage(filteredProfiles()).visible) {
    if (target.checked) selected.add(id);
    else selected.delete(id);
  }
  render();
});

$('bulk-open').addEventListener('click', () => {
  let declined = false; // recusou uma vez: não pergunta de novo a cada perfil
  const askDownload = async (profile, error) => {
    if (declined) throw error;
    declined = !(await offerDownload(profile));
    return !declined;
  };
  let accepted = null; // IP repetido: a primeira resposta vale para os outros
  const askSharedOnce = async (profile, error) => {
    if (error.code === 'IP_SHARED_BLOCKED') throw error;
    accepted ??= (await askSharedIp(profile.name, error.message, { many: selected.size > 1 })) === 'open';
    if (!accepted) throw new Error(`não foi aberto. ${error.message}`);
    return true;
  };
  runOnSelected(isClosed, (profile) => openOrRenew(profile, { askDownload, askShared: askSharedOnce }));
});
$('bulk-close').addEventListener('click', () => runOnSelected((p) => p.status === 'open', ({ id }) => api('POST', `/profiles/${id}/close`)));
$('bulk-delete').addEventListener('click', () => {
  const targets = profiles.filter((p) => selected.has(p.id) && isClosed(p));
  const open = selected.size - targets.length;
  const note = open ? ` Os ${open} que estão abertos ficam.` : '';
  if (!confirm(`Mandar ${targets.length} perfil(is) para a lixeira? Os logins ficam guardados por 30 dias.${note}`)) return;
  const ids = new Set(targets.map((p) => p.id)); // só o que foi confirmado, mesmo que outro feche agora
  runOnSelected((p) => ids.has(p.id), ({ id }) => api('DELETE', `/profiles/${id}`));
});
$('bulk-group').addEventListener('click', () => {
  $('group-form').reset();
  $('group-editor').showModal();
});
onSubmit($('group-form'), async () => {
  const group = $('group-form').elements.group_name.value;
  $('group-editor').close();
  await runOnSelected(() => true, ({ id }) => api('PUT', `/profiles/${id}`, { group_name: group }));
});

/** Mudar o filtro volta para a primeira página. */
function applyFilter() {
  page = 0;
  render();
}
$('search').addEventListener('input', applyFilter);
$('page-size').addEventListener('change', applyFilter);
$('group-filter').addEventListener('change', ({ target }) => {
  groupFilter = target.value === 'all' ? null : target.value.slice(2);
  applyFilter();
});
$('clear-tag').addEventListener('click', () => {
  tagFilter = null;
  applyFilter();
});
$('previous').addEventListener('click', () => { page -= 1; render(); });
$('next').addEventListener('click', () => { page += 1; render(); });
$('reload').addEventListener('click', () => run(async () => {}));

document.querySelector('.tabs').addEventListener('click', (event) => {
  const next = event.target.closest('button')?.dataset.tab;
  if (!next) return;
  tab = next;
  render();
});
$('summary-rows').addEventListener('click', (event) => {
  if (!event.target.closest('button')) return;
  const { id } = event.target.closest('tr').dataset;
  groupFilter = tab === 'groups' ? id : null;
  tagFilter = tab === 'tags' ? id : null;
  $('search').value = '';
  tab = 'profiles';
  applyFilter();
});

$('trash-rows').addEventListener('click', (event) => {
  const action = event.target.closest('button')?.dataset.action;
  if (!action) return;
  const { id } = event.target.closest('tr').dataset;
  if (action === 'restore') return runOnProfile(id, () => api('POST', `/trash/${id}/restore`));
  const { name } = trash.find((p) => p.id === id);
  if (confirm(`Apagar "${name}" de vez? Os logins e cookies dele serão apagados. Não tem volta.`)) {
    runOnProfile(id, () => api('DELETE', `/trash/${id}`));
  }
});
$('empty-trash').addEventListener('click', () => {
  const targets = trash; // só o que foi confirmado
  if (!confirm(`Apagar de vez os ${targets.length} perfil(is) da lixeira? Os logins e cookies deles serão apagados. Não tem volta.`)) return;
  runOnMany(targets, ({ id }) => api('DELETE', `/trash/${id}`));
});

$('new').addEventListener('click', () => {
  showView('profiles');
  run(() => openEditor(null));
});

// Escolher na lista preenche o campo; digitar no campo desfaz a escolha.
form.elements.proxy_id.addEventListener('change', ({ target }) => {
  form.elements.proxy.value = target.value ? target.selectedOptions[0].text : '';
  proxyTouched = true;
  renderProxyAdvice();
});
form.elements.proxy.addEventListener('input', () => {
  form.elements.proxy_id.value = '';
  proxyTouched = true;
  renderProxyAdvice();
});

let view = 'profiles';
function showView(next) {
  if (next === view) return;
  view = next;
  for (const section of document.querySelectorAll('[data-screen]')) section.hidden = section.dataset.screen !== view;
  for (const item of document.querySelectorAll('nav [data-view]')) item.setAttribute('aria-pressed', String(item.dataset.view === view));
  if (view === 'proxies') refreshProxies().catch((error) => showError($('proxy-message'), error));
  if (view === 'backup') refreshBackup();
}
document.querySelector('nav').addEventListener('click', (event) => {
  const next = event.target.closest('button')?.dataset.view;
  if (next) showView(next);
});
$('cancel').addEventListener('click', () => $('editor').close());
$('close-all').addEventListener('click', () => run(() => api('POST', '/browsers/close-all')));

/** Atualiza sozinho: a janela de um perfil pode ser fechada na mão. */
let offline = false;
async function poll() {
  try {
    await refresh();
    await refreshPurchases();
    if (view === 'proxies') await refreshProxies();
    if (view === 'backup') await refreshBackup();
    if (offline) showError($('message'), null);
    offline = false;
  } catch (error) {
    offline = true;
    showError($('message'), error);
  }
  setTimeout(poll, REFRESH_MS);
}
poll();
