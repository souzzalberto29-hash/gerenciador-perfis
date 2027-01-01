import { $, actionsCell, api, button, cell, icon, moreButton, onSubmit, replaceRows, showError, showMenu, splitTags } from './ui.js';

/** O servidor testa 4 por vez. Com 3 daqui, sobra conexão para o resto da tela. */
const TEST_WORKERS = 3;
const MAX_ROWS = 500;

const form = $('proxy-form');
const importForm = $('import-form');
const usersForm = $('users-form');

let proxies = [];
let lastSnapshot = '';
let editing = null;
let testingAll = false;
/** id do proxy com o menu aberto */
let menuId = null;
/** id do proxy que acabou de ser copiado: o menu avisa e fecha sozinho */
let copied = null;
let copiedTimer;
/** Cópias do banco com senhas em texto puro, como a tela mostrou por último. */
let oldCopies = [];
/** id -> texto mostrado enquanto o pedido não termina */
const busy = new Map();

export async function loadProxies() {
  proxies = await api('GET', '/proxies');
  return proxies;
}

export const proxyName = (proxy) => (proxy.name ? `${proxy.name} (${proxy.address})` : proxy.address);

/** Proxies que pararam de responder com o perfil aberto. */
export function showProxiesDown(down) {
  const text = down.map((proxy) => {
    const { profiles } = proxy;
    const who = profiles.length === 1 ? `O perfil ${profiles[0]} continua aberto` : `Os perfis ${profiles.join(', ')} continuam abertos`;
    const time = new Date(proxy.since).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return `O proxy ${proxyName(proxy)} não responde desde ${time}. ${who}, mas os sites podem não carregar. Nada sai pelo seu IP.`;
  });
  if (down.length) text.push('Confira a sua internet e teste o proxy na tela Proxies.');
  for (const id of ['proxies-down', 'proxies-down-proxies']) {
    $(id).hidden = !down.length;
    if ($(id).textContent !== text.join(' ')) $(id).textContent = text.join(' '); // não repete o aviso no leitor de tela
  }
}

function lines(className, ...texts) {
  const td = cell('', className);
  for (const { text, className: name = '' } of texts.filter(Boolean)) {
    const line = document.createElement('div');
    line.textContent = text;
    line.className = name;
    td.append(line);
  }
  return td;
}

function testCell(proxy) {
  if (busy.has(proxy.id)) return lines('test', { text: busy.get(proxy.id), className: 'muted' });
  if (!proxy.last_test_at) return lines('test', { text: 'Nunca testado', className: 'muted' });
  const rotated = proxy.rotation_requested_at && proxy.rotation_requested_at >= (proxy.last_success_at ?? '');
  const when = { text: new Date(proxy.last_test_at).toLocaleString('pt-BR'), className: 'muted' };
  return lines('test',
    proxy.last_test_ok ? { text: `Funciona, ${proxy.last_latency_ms} ms`, className: 'good' } : { text: proxy.last_test_error, className: 'bad' },
    when,
    rotated && { text: 'IP girado depois do teste. Teste de novo.', className: 'bad' });
}

const isActive = ({ purchase }) => Boolean(purchase && !purchase.expired);

/** O proxy pode começar um teste, ou ser apagado, com o menu dele aberto. */
function updateMenu() {
  const proxy = proxies.find((p) => p.id === menuId);
  const disabled = !proxy || busy.has(menuId);
  const item = (action) => $('proxy-menu').querySelector(`[data-action="${action}"]`);
  item('copy').textContent = copied && copied === menuId ? 'Copiado' : 'Copiar proxy';
  item('rotate').hidden = !proxy?.has_rotation_url;
  for (const action of ['rotate', 'edit']) item(action).disabled = disabled;
  item('delete').disabled = disabled || proxy.profiles.length > 0 || isActive(proxy);
}

function row(proxy) {
  const tr = document.createElement('tr');
  tr.dataset.id = proxy.id;
  const { purchase } = proxy;
  const active = isActive(proxy);
  const exit = proxy.last_ip
    ? [{ text: proxy.last_ip }, { text: [proxy.last_country, proxy.last_timezone].filter(Boolean).join(', ') || 'País não informado', className: 'muted' }]
    : [{ text: 'Desconhecida', className: 'muted' }];
  const testButton = button('Testar', 'test', { disabled: busy.has(proxy.id), className: 'primary' });
  testButton.prepend(icon('refresh'), ' ');
  const operation = actionsCell(
    ...(active ? [button('Renovar', 'renew')] : []), // quem responde é o purchases.js
    testButton,
    moreButton(),
  );
  operation.className = 'operation';
  tr.append(
    lines('name', { text: proxy.name || 'Sem apelido', className: proxy.name ? '' : 'muted' }, { text: proxy.address, className: 'proxy' },
      purchase && { text: `Comprada aqui, ${active ? 'vence' : 'venceu'} em ${new Date(purchase.expires_at).toLocaleDateString('pt-BR', { timeZone: 'UTC' })}`, className: active ? 'muted' : 'bad' },
      active && purchase.late_since && {
        text: `É a proxy que você pagou em ${new Date(purchase.late_since).toLocaleDateString('pt-BR')}. Deu um problema na hora e ela chegou depois.`, className: 'muted',
      },
      proxy.tags.length > 0 && { text: proxy.tags.join(', '), className: 'muted' }),
    lines('exit', ...exit),
    testCell(proxy),
    lines('users', { text: proxy.profiles.map((p) => p.name).join(', ') || 'Nenhum', className: proxy.profiles.length ? '' : 'muted' },
      ...proxy.alerts.map((alert) => ({ text: alert.message, className: 'bad' }))),
    operation,
  );
  return tr;
}

function visibleProxies() {
  const term = $('proxy-search').value.trim().toLowerCase();
  return proxies.filter((p) => [p.name, p.address, p.last_ip ?? '', p.last_country ?? '', ...p.tags].some((text) => text.toLowerCase().includes(term)));
}

function render() {
  updateMenu();
  const visible = visibleProxies();
  replaceRows($('proxy-rows'), visible.slice(0, MAX_ROWS).map(row));
  const alerts = proxies.filter((p) => p.alerts.length).length;
  $('proxy-summary').textContent = `${proxies.length} cadastrados${alerts ? `, ${alerts} com alerta` : ''}`;
  $('test-all').textContent = testingAll ? 'Parar testes' : 'Testar todos';
  $('test-all').disabled = !testingAll && visible.length === 0;
  $('proxy-empty').hidden = visible.length > 0 && visible.length <= MAX_ROWS;
  if (visible.length > MAX_ROWS) $('proxy-empty').textContent = `Mostrando ${MAX_ROWS} de ${visible.length}. Use o filtro para achar os outros.`;
  else $('proxy-empty').textContent = proxies.length ? 'Nenhum proxy com esse filtro.' : 'Nenhum proxy ainda. Clique em "Importar lista".';
}

const isUnreadable = (proxy) => proxy.alerts.some((alert) => alert.type === 'PASSWORD_UNREADABLE');

function renderSecrets({ unprotected, old_copies: copies }) {
  oldCopies = copies;
  $('unprotected').hidden = !unprotected;
  $('unprotected').textContent = `${unprotected} proxy(s) ainda com a senha sem criptografia: o Windows não conseguiu criar a chave. Feche e abra o programa para tentar de novo.`;
  $('old-copies').hidden = !copies.length;
  if (!copies.length) return;
  const newest = new Date(copies[0].created_at).toLocaleString('pt-BR');
  $('old-copies-text').textContent = `${copies.length} cópia(s) antiga(s) do banco podem ter senhas de proxy sem criptografia. `
    + `A mais nova é de ${newest}. O programa faz uma cópia antes de cada atualização do banco, inclusive da que passou a criptografar as senhas. `
    + 'Confira se os proxies funcionam e depois apague.';
}

export async function refreshProxies() {
  const blockShared = $('block-shared-ip');
  const { shared_ip: sharedIp } = await api('GET', '/settings');
  if (!blockShared.disabled) blockShared.checked = sharedIp === 'block'; // travado = salvando
  renderSecrets(await api('GET', '/secrets'));
  const snapshot = JSON.stringify(await loadProxies());
  if (snapshot === lastSnapshot) return;
  lastSnapshot = snapshot;
  render();
}

/** Executa e devolve se deu certo. O erro aparece no topo da tela. */
async function run(action) {
  showError($('proxy-message'), null);
  try {
    await action();
    await refreshProxies();
    return true;
  } catch (error) {
    showError($('proxy-message'), error);
    return false;
  }
}

async function runOnProxy(id, label, action) {
  if (busy.has(id)) return true;
  busy.set(id, label);
  render();
  const ok = await run(action);
  busy.delete(id);
  render();
  return ok;
}

const test = (id) => runOnProxy(id, 'Testando...', () => api('POST', `/proxies/${id}/test`));

async function copy(id) {
  if (!(await run(() => api('POST', `/proxies/${id}/copy`)))) return $('proxy-menu').hidePopover(); // o erro está no topo
  copied = id;
  updateMenu();
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied = null;
    if (menuId === id) $('proxy-menu').hidePopover();
    updateMenu();
  }, 1500);
}

/** Testa o que está na lista. Para sozinho se o serviço de consulta falhar. */
async function testAll() {
  if (testingAll) {
    testingAll = false;
    return render();
  }
  testingAll = true;
  const queue = visibleProxies().filter((p) => !isUnreadable(p)).map((p) => p.id); // sem a senha não há o que testar
  const worker = async () => {
    while (testingAll && queue.length) {
      if (!(await test(queue.shift()))) testingAll = false;
    }
  };
  await Promise.all(Array.from({ length: TEST_WORKERS }, worker));
  testingAll = false;
  render();
}

function openProxyEditor(proxy) {
  editing = proxy;
  form.reset();
  $('proxy-title').textContent = proxy ? 'Editar proxy' : 'Novo proxy';
  const fields = form.elements;
  for (const name of ['type', 'host', 'port', 'username', 'name']) fields[name].value = proxy?.[name] ?? (name === 'type' ? 'http' : '');
  fields.tags.value = proxy?.tags.join(', ') ?? '';
  // Os segredos não voltam do servidor: só dá para trocar ou manter.
  fields.password.placeholder = proxy && isUnreadable(proxy) ? 'Ilegível. Digite de novo.' : proxy?.has_password ? 'Guardada. Vazio mantém.' : '';
  fields.rotation_url.placeholder = proxy?.has_rotation_url ? 'Guardado. Vazio mantém.' : 'https://';
  $('clear-rotation').hidden = !proxy?.has_rotation_url;
  showError($('proxy-form-error'), null);
  $('proxy-editor').showModal();
}

onSubmit(form, async () => {
  const fields = form.elements;
  const body = {
    type: fields.type.value, host: fields.host.value, port: fields.port.value,
    username: fields.username.value, name: fields.name.value, tags: splitTags(fields.tags.value),
  };
  if (fields.password.value) body.password = fields.password.value;
  if (fields.rotation_url.value) body.rotation_url = fields.rotation_url.value;
  else if (fields.clear_rotation.checked) body.rotation_url = null;
  if (editing) await api('PUT', `/proxies/${editing.id}`, body);
  else await api('POST', '/proxies', body);
  $('proxy-editor').close();
  await run(async () => {});
});

function showImportResult(result) {
  $('import-result').hidden = false;
  $('import-totals').textContent = `${result.created} cadastrados, ${result.duplicates} repetidos, ${result.rejected} recusados`;
  const problems = result.lines.filter((line) => line.status !== 'created');
  $('import-lines').replaceChildren(...problems.map(({ line, status, reason }) => {
    const li = document.createElement('li');
    li.textContent = `Linha ${line}: ${status === 'duplicate' ? 'repetido, não foi cadastrado de novo' : reason}`;
    return li;
  }));
}

onSubmit(importForm, async () => {
  const { text, default_type: type, labels } = importForm.elements;
  showImportResult(await api('POST', '/proxies/import', { text: text.value, default_type: type.value, tags: splitTags(labels.value) }));
  await run(async () => {});
});

async function openUsers(proxy) {
  const profiles = await api('GET', '/profiles');
  editing = proxy;
  $('users-title').textContent = `Perfis que usam ${proxyName(proxy)}`;
  $('users-list').replaceChildren(...profiles.map((profile) => {
    const label = document.createElement('label');
    label.className = 'check';
    const box = document.createElement('input');
    Object.assign(box, { type: 'checkbox', value: profile.id, checked: profile.proxy_id === proxy.id, defaultChecked: profile.proxy_id === proxy.id });
    const other = profile.proxy && profile.proxy_id !== proxy.id ? ' (usa outro)' : '';
    label.append(box, ` ${profile.name}${other}`);
    return label;
  }));
  $('users-empty').hidden = profiles.length > 0;
  showError($('users-error'), null);
  $('users').showModal();
}

onSubmit(usersForm, async () => {
  const changed = [...$('users-list').querySelectorAll('input')].filter((box) => box.checked !== box.defaultChecked);
  const removed = changed.filter((box) => !box.checked).length;
  if (removed && !confirm(`${removed} perfil(is) vão ficar sem proxy e sair pelo IP desta máquina. Continuar?`)) return;
  for (const box of changed) {
    await api('PUT', `/profiles/${box.value}`, { proxy_id: box.checked ? editing.id : null });
    box.defaultChecked = box.checked; // se o próximo falhar, este não é enviado de novo
  }
  $('users').close();
  await run(async () => {});
});

$('proxy-rows').addEventListener('click', (event) => {
  const target = event.target.closest('button');
  const id = target?.closest('tr').dataset.id;
  if (target?.dataset.action === 'test') test(id);
  else if (target?.dataset.action === 'menu') {
    menuId = id;
    updateMenu();
    showMenu($('proxy-menu'), target);
  }
});

$('proxy-menu').addEventListener('click', (event) => {
  const action = event.target.closest('button')?.dataset.action;
  const id = menuId;
  const proxy = proxies.find((p) => p.id === id);
  if (!action || !proxy) return;
  if (action === 'copy') return copy(id); // fica aberto para mostrar "Copiado"
  $('proxy-menu').hidePopover();
  if (action === 'rotate') runOnProxy(id, 'Girando o IP...', () => api('POST', `/proxies/${id}/rotate`));
  else if (action === 'edit') openProxyEditor(proxy);
  else if (action === 'users') run(() => openUsers(proxy));
  else if (confirm(`Apagar o proxy ${proxyName(proxy)}?`)) runOnProxy(id, 'Apagando...', () => api('DELETE', `/proxies/${id}`));
});

$('delete-old-copies').addEventListener('click', () => {
  const names = oldCopies.map((copy) => copy.name); // só as que a pessoa viu
  const warning = proxies.some(isUnreadable) ? ' ATENÇÃO: há proxies com a senha ilegível, e estas cópias podem ser o único lugar com ela.' : '';
  if (!confirm(`Apagar ${names.length} cópia(s) antiga(s) do banco? Sem elas não dá para voltar à versão anterior do programa. Não tem volta.${warning}`)) return;
  run(() => api('POST', '/secrets/delete-old-copies', { names }));
});
$('new-proxy').addEventListener('click', () => openProxyEditor(null));
$('block-shared-ip').addEventListener('change', async ({ target }) => {
  target.disabled = true;
  const saved = await run(() => api('PUT', '/settings', { shared_ip: target.checked ? 'block' : 'warn' }));
  if (!saved) target.checked = !target.checked;
  target.disabled = false;
});
$('test-all').addEventListener('click', testAll);
$('proxy-search').addEventListener('input', render);
$('import').addEventListener('click', () => {
  importForm.reset();
  $('import-result').hidden = true;
  showError($('import-error'), null);
  $('importer').showModal();
});
// A lista colada tem senhas: não fica na página depois de fechar.
$('importer').addEventListener('close', () => importForm.reset());
$('proxy-editor').addEventListener('close', () => form.reset());
