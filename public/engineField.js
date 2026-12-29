import { $, api, showError } from './ui.js';

const STANDARD = 'playwright';
const FINGERPRINT = 'fingerprint-chromium';
const POLL_MS = 1000;
const STEP = { downloading: 'Baixando', verifying: 'Conferindo o arquivo...', extracting: 'Instalando...' };

const major = (version) => Number(version?.split('.')[0]);
const megabytes = (bytes) => Math.round(bytes / 1024 / 1024);

function create(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}

const label = create('label', { textContent: 'Navegador ' });
const select = create('select', { name: 'engine' });
const note = create('small', { id: 'engine-note' });
const step = create('small', { id: 'engine-step', hidden: true });
const progress = create('progress', { max: 1, value: 0, hidden: true });
const download = create('button', { type: 'button', textContent: 'Baixar navegador', hidden: true });
const failure = create('p', { className: 'error', hidden: true });
step.setAttribute('role', 'status');
failure.setAttribute('role', 'alert');
progress.setAttribute('aria-label', 'Andamento do download');
select.setAttribute('aria-describedby', note.id);
label.append(select);
Object.assign($('engine-field').style, { display: 'grid', gap: '6px', justifyItems: 'stretch' });
$('engine-field').append(label, note, step, progress, download, failure);

let profile;
let engine;
let timer;

/** O navegador só abre uma pasta usada por versão igual ou mais antiga que a dele. */
function noteText() {
  const version = major(engine.version);
  if (profile && profile.status !== 'closed') return 'Feche o perfil para trocar o navegador.';
  if (select.value === STANDARD) {
    return profile?.engine === FINGERPRINT
      ? `Atenção: depois de abrir no padrão, que é mais novo, este perfil não abre mais no ${version}.`
      : '';
  }
  // Sem a versão gravada, um perfil que já abriu usou o navegador padrão.
  const last = major(profile?.engine_version);
  if (last > version || (!last && profile?.last_opened_at)) {
    return `Atenção: este perfil já foi usado no navegador padrão (${last || 161}) e não abre no ${version}, que é mais antigo. `
      + 'Os logins continuam guardados no padrão. Para usar este navegador, crie um perfil novo.';
  }
  return `Um perfil já usado no navegador padrão não abre neste, que é mais antigo (${version}).`;
}

function render() {
  note.textContent = noteText();
  note.hidden = !note.textContent;
  note.className = note.textContent.startsWith('Atenção') ? 'bad' : '';
  const wanted = select.value === FINGERPRINT && !engine.installed;
  const running = engine.state !== 'idle';
  download.hidden = !wanted || running;
  download.textContent = `Baixar navegador (${megabytes(engine.total_bytes)} MB)`;
  step.hidden = !wanted;
  step.textContent = !running ? 'Falta baixar este navegador. É só uma vez, e serve para todos os perfis.'
    : STEP[engine.state] + (engine.state === 'downloading'
      ? ` ${megabytes(engine.received_bytes)} de ${megabytes(engine.total_bytes)} MB` : '');
  progress.hidden = !wanted || !running;
  progress.value = engine.received_bytes / engine.total_bytes;
  showError(failure, wanted && !running && engine.error ? new Error(engine.error) : null);
}

/** Acompanha o download enquanto a janela do perfil está aberta. Fechar não interrompe. */
function follow() {
  clearTimeout(timer);
  if (engine.state === 'idle') return;
  timer = setTimeout(async () => {
    if (!$('editor').open) return;
    engine = await api('GET', '/engine').catch(() => engine);
    render();
    follow();
  }, POLL_MS);
}

select.addEventListener('change', render);
download.addEventListener('click', async () => {
  download.disabled = true;
  try {
    engine = await api('POST', '/engine/download');
    render();
    follow();
  } catch (error) {
    showError(failure, error);
  } finally {
    download.disabled = false;
  }
});

/** Prepara o campo para um perfil, ou para um novo se vier vazio. */
export async function fillEngine(current) {
  engine = await api('GET', '/engine');
  profile = current;
  select.replaceChildren(
    new Option('Padrão', STANDARD),
    new Option(`Fingerprint Chromium ${major(engine.version)}`, FINGERPRINT),
  );
  select.value = profile?.engine ?? engine.default_engine;
  select.disabled = Boolean(profile) && profile.status !== 'closed';
  render();
  follow();
}

/** Só entra no pedido se mudou: salvar outro campo não mexe no navegador. */
export function engineChange() {
  return select.value === profile?.engine ? {} : { engine: select.value };
}
