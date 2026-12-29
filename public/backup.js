import { $, actionsCell, api, button, cell, onSubmit, replaceRows, showError } from './ui.js';

const MAX_ROWS = 200;
const FAST_MS = 700;
const NOW = { active: 'Existe', trash: 'Na lixeira', missing: 'Não existe mais' };
const STEP = { backup: 'Copiando', restore: 'Restaurando', undo: 'Desfazendo' };

const form = $('backup-form');
let status = null;
let list = [];
/** Backup aberto na janela de restaurar */
let opened = null;
let lastSnapshot = '';
let timer = null;

const date = (at) => new Date(at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function size(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: value < 10 && unit > 1 ? 1 : 0 })} ${units[unit]}`;
}

function paragraph(text, className = '') {
  const p = document.createElement('p');
  p.textContent = text;
  p.className = className;
  return p;
}

function warnings() {
  const { destination, last_error: error } = status;
  const texts = [];
  if (destination.error) texts.push(destination.error);
  else if (error) texts.push(`O último backup não terminou. ${error}`);
  if (destination.same_disk) texts.push('A pasta fica no mesmo disco dos perfis. Se o disco estragar, você perde os dois. Prefira um HD externo.');
  if (destination.synced) texts.push('Esta pasta parece ser enviada para a internet (OneDrive, Dropbox ou parecido). Seus logins iriam junto. Prefira outra.');
  return texts.join(' ');
}

function leftOutText({ name, reason, copied_at: at }) {
  return `${name}: ${reason}, ${at ? `vale a cópia de ${date(at)}` : 'ainda sem cópia'}`;
}

function backupRow(backup) {
  const tr = document.createElement('tr');
  tr.dataset.id = backup.id;
  if (backup.damaged) {
    tr.append(cell(backup.id, ''), cell('Danificado, não dá para restaurar', 'bad'), cell('-', ''), cell('-', ''), cell('', 'operation'));
    return tr;
  }
  const out = cell('', '');
  if (!backup.left_out.length) out.textContent = 'Nenhum';
  else {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = plural(backup.left_out.length, 'perfil', 'perfis');
    details.append(summary, ...backup.left_out.map((p) => paragraph(leftOutText(p), 'muted')));
    out.append(details);
  }
  const operation = actionsCell(button('Restaurar', 'restore', { disabled: Boolean(status.job) }));
  operation.className = 'operation';
  tr.append(cell(date(backup.created_at) + (backup.own ? '' : ' (de outra instalação)'), ''), cell(backup.profiles, ''),
    cell(`${size(backup.bytes)} (${size(backup.written_bytes)} novos)`, ''), out, operation);
  return tr;
}

function undoRow(entry) {
  const tr = document.createElement('tr');
  tr.dataset.id = entry.id;
  const operation = actionsCell(button('Desfazer', 'undo', { disabled: Boolean(status.job) }));
  operation.className = 'operation';
  tr.append(cell(entry.name, 'name'), cell(date(entry.created_at), ''), cell(date(entry.expires_at), ''), operation);
  return tr;
}

function renderResult() {
  const result = status.last_restore;
  $('backup-result').hidden = !result;
  if (!result) return;
  const lines = [];
  if (result.error) lines.push(paragraph(result.error, 'bad'));
  else lines.push(paragraph(plural(result.restored.length, 'perfil restaurado.', 'perfis restaurados.'), result.restored.length ? 'good' : ''));
  // "Ainda existe" é o esperado ao pedir só os que faltam: não vira uma lista de avisos.
  const kept = result.skipped.filter((p) => p.reason === 'ainda existe').length;
  if (kept) lines.push(paragraph(`${plural(kept, 'perfil ainda existe e não foi', 'perfis ainda existem e não foram')} alterado${kept === 1 ? '' : 's'}.`));
  for (const p of result.skipped.filter((s) => s.reason !== 'ainda existe')) lines.push(paragraph(`${p.name}: não restaurado, ${p.reason}`, 'bad'));
  if (result.needs_password.length) {
    lines.push(paragraph(`A senha do proxy não abriu e precisa ser digitada de novo, na tela Proxies: ${result.needs_password.join(', ')}`, 'bad'));
  }
  $('backup-result').replaceChildren(...lines);
}

function render() {
  const { job, destination } = status;
  const newest = list.find((b) => !b.damaged && b.own);
  $('backup-last').textContent = status.last_success_at ? date(status.last_success_at) : 'Nunca';
  $('backup-size').textContent = newest ? size(newest.bytes) : '-';
  $('backup-path').textContent = (destination.path ?? 'Nenhuma escolhida')
    + (destination.available ? ` (${size(destination.free_bytes)} livres)` : '');
  $('backup-warning').textContent = warnings();
  $('backup-warning').hidden = !$('backup-warning').textContent;
  $('backup-run').disabled = Boolean(job);
  $('backup-progress').hidden = !job;
  if (job) $('backup-progress').value = job.total ? job.done / job.total : 0;
  if (job) $('backup-step').textContent = `${STEP[job.kind]}${job.total ? ` ${job.done} de ${job.total}` : ''}...`;
  else $('backup-step').textContent = status.automatic ? 'Automático: uma vez por dia' : 'Automático desligado';
  renderResult();
  replaceRows($('backup-rows'), list.map(backupRow));
  $('backup-empty').hidden = list.length > 0;
  $('undo').hidden = !status.undo.length;
  replaceRows($('undo-rows'), status.undo.map(undoRow));
}

/** Atualiza a tela. Com algo em andamento, repete mais depressa que o resto do programa. */
export async function refreshBackup() {
  clearTimeout(timer);
  try {
    status = await api('GET', '/backup');
    if (!status.job) list = status.destination.available ? await api('GET', '/backup/list') : [];
    const snapshot = JSON.stringify([status, list]);
    if (snapshot !== lastSnapshot) render();
    lastSnapshot = snapshot;
  } catch (error) {
    showError($('backup-message'), error);
  }
  if (status?.job) timer = setTimeout(refreshBackup, FAST_MS);
}

/** Executa, mostra o erro na tela de Backup e devolve se deu certo. */
async function run(action, place = $('backup-message')) {
  showError(place, null);
  let ok = true;
  try {
    await action();
  } catch (error) {
    showError(place, error);
    ok = false;
  }
  await refreshBackup();
  return ok;
}

$('backup-run').addEventListener('click', () => run(() => api('POST', '/backup/run')));

$('backup-settings').addEventListener('click', () => {
  if (!status) return;
  form.elements.destination.value = status.destination.path ?? '';
  form.elements.keep.value = status.keep;
  form.elements.automatic.checked = status.automatic;
  $('backup-pick').hidden = !status.can_pick_folder;
  showError(form.querySelector('[role="alert"]'), null);
  $('backup-editor').showModal();
});
$('backup-pick').addEventListener('click', async () => {
  try {
    const { path } = await api('POST', '/backup/pick-folder');
    if (path) form.elements.destination.value = path;
  } catch (error) {
    showError(form.querySelector('[role="alert"]'), error);
  }
});
onSubmit(form, async () => {
  const { destination, keep, automatic } = form.elements;
  const fewer = Number(keep.value) < status.keep;
  if (fewer && !confirm(`No próximo backup, só os últimos ${keep.value} ficam. Os mais antigos serão apagados. Continuar?`)) return;
  const body = { keep: Number(keep.value), automatic: automatic.checked };
  const path = destination.value.trim();
  const missing = status.destination.chosen && !status.destination.available;
  // Com o HD desligado ainda dá para mudar o resto.
  if (path !== status.destination.path || !status.destination.chosen
    || (missing && confirm('A pasta do backup não está acessível. Criar de novo neste caminho? Cancelar salva só as outras opções.'))) body.destination = path;
  await api('PUT', '/backup/settings', body);
  $('backup-editor').close();
  await run(async () => {});
});

function renderRestore() {
  const term = $('restore-search').value.trim().toLowerCase();
  const found = opened.profiles.filter((p) => `${p.number} ${p.name}`.toLowerCase().includes(term));
  replaceRows($('restore-rows'), found.slice(0, MAX_ROWS).map((p) => {
    const tr = document.createElement('tr');
    tr.dataset.id = p.id;
    const operation = actionsCell(button('Restaurar', 'one', { disabled: !p.copied_at }));
    operation.className = 'operation';
    tr.append(cell(p.number, 'number'), cell(p.name, 'name'), cell(p.copied_at ? date(p.copied_at) : 'Sem cópia', ''), cell(NOW[p.now], ''), operation);
    return tr;
  }));
  $('restore-more').hidden = found.length > 0 && found.length <= MAX_ROWS;
  $('restore-more').textContent = found.length ? `Mostrando ${MAX_ROWS} de ${found.length}. Use a busca.` : 'Nenhum perfil com essa busca.';
  $('restore-missing').disabled = !opened.profiles.some((p) => p.now === 'missing' && p.copied_at);
}

async function restore(body) {
  if (await run(() => api('POST', `/backup/list/${opened.id}/restore`, body), $('restore-error'))) $('restore').close();
}

$('backup-rows').addEventListener('click', (event) => {
  if (!event.target.closest('button')) return;
  const { id } = event.target.closest('tr').dataset;
  run(async () => {
    opened = await api('GET', `/backup/list/${id}`);
    $('restore-title').textContent = `Restaurar o backup de ${date(opened.created_at)}`;
    $('restore-search').value = '';
    showError($('restore-error'), null);
    renderRestore();
    $('restore').showModal();
  });
});
$('restore-search').addEventListener('input', renderRestore);
$('restore-close').addEventListener('click', () => $('restore').close());
$('restore-rows').addEventListener('click', (event) => {
  if (!event.target.closest('button')) return;
  const { id } = event.target.closest('tr').dataset;
  const profile = opened.profiles.find((p) => p.id === id);
  const overwrite = profile.now !== 'missing';
  if (overwrite && !confirm(`"${profile.name}" ainda existe. Trocar pelo que estava no backup de ${date(profile.copied_at)}? Dá para desfazer por 7 dias.`)) return;
  restore({ profile_id: id, overwrite });
});
$('restore-missing').addEventListener('click', () => restore({}));
$('restore-all').addEventListener('click', () => {
  const now = opened.profiles.filter((p) => p.now !== 'missing').length;
  if (now && !confirm(`${plural(now, 'perfil que ainda existe será trocado', 'perfis que ainda existem serão trocados')} pelo que está no backup. Dá para desfazer por 7 dias. Continuar?`)) return;
  restore({ overwrite: true });
});
$('undo-rows').addEventListener('click', (event) => {
  if (!event.target.closest('button')) return;
  const { id } = event.target.closest('tr').dataset;
  const { name } = status.undo.find((entry) => entry.id === id);
  if (confirm(`Voltar "${name}" ao que era antes de restaurar?`)) run(() => api('POST', `/backup/undo/${id}`));
});
