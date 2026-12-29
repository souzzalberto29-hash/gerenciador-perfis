import { $, api, showError } from './ui.js';

export const FINGERPRINT = 'fingerprint-chromium';
const POLL_MS = 1000;
const STEP = { downloading: 'Baixando', verifying: 'Conferindo o arquivo...', extracting: 'Instalando...' };

const megabytes = (bytes) => Math.round(bytes / 1024 / 1024);

export function create(tag, properties) {
  return Object.assign(document.createElement(tag), properties);
}

/**
 * Situação, andamento e botão de baixar. Nunca começa sozinho: só pelo botão.
 * `isOpen` diz se a janela onde ele está continua aberta: fechar não interrompe o download,
 * só para de acompanhar. `onChange` recebe cada situação nova.
 */
export function downloadPanel({ buttonText, missingText, isOpen, onChange }) {
  const root = create('div', { className: 'download' });
  const step = create('small', {});
  const progress = create('progress', { max: 1, value: 0 });
  const start = create('button', { type: 'button' });
  const failure = create('p', { className: 'error' });
  step.setAttribute('role', 'status');
  failure.setAttribute('role', 'alert');
  progress.setAttribute('aria-label', 'Andamento do download');
  root.append(step, progress, start, failure);

  let engine;
  let timer;

  function stepText() {
    if (!engine.available) return 'Este navegador só funciona no Windows.';
    if (engine.state === 'idle') return missingText;
    if (engine.state !== 'downloading') return STEP[engine.state];
    return `${STEP.downloading} ${megabytes(engine.received_bytes)} de ${megabytes(engine.total_bytes)} MB`;
  }

  function show(next) {
    engine = next;
    const running = engine.state !== 'idle';
    step.textContent = stepText();
    progress.hidden = !running;
    progress.value = engine.received_bytes / engine.total_bytes;
    start.hidden = running || !engine.available;
    start.textContent = `${buttonText} (${megabytes(engine.total_bytes)} MB)`;
    showError(failure, !running && engine.error ? new Error(engine.error) : null);
    clearTimeout(timer);
    if (running) timer = setTimeout(follow, POLL_MS);
  }

  function update(next) {
    show(next);
    onChange(next);
  }

  async function follow() {
    if (!isOpen()) return;
    update(await api('GET', '/engine').catch(() => engine));
  }

  start.addEventListener('click', async () => {
    start.disabled = true;
    try {
      update(await api('POST', '/engine/download'));
    } catch (error) {
      showError(failure, error);
    } finally {
      start.disabled = false;
    }
  });

  return { root, show };
}

const dialog = $('engine-dialog');
const READY = 'ready';
const panel = downloadPanel({
  buttonText: 'Baixar e abrir',
  missingText: 'É só uma vez, e serve para todos os perfis.',
  isOpen: () => dialog.open,
  onChange: (engine) => { if (engine.installed && dialog.open) dialog.close(READY); },
});
$('engine-dialog-panel').append(panel.root);
$('engine-dialog-close').addEventListener('click', () => dialog.close());

async function ask(profile) {
  const engine = await api('GET', '/engine');
  if (engine.installed) return true; // terminou de baixar neste instante
  $('engine-dialog-text').textContent = `O perfil "${profile.name}" usa o Fingerprint Chromium, que ainda não foi baixado. `
    + 'O perfil abre quando o download terminar. Se você fechar esta janela, o download continua, mas o perfil não abre sozinho.';
  dialog.returnValue = '';
  panel.show(engine);
  dialog.showModal();
  await new Promise((resolve) => { dialog.addEventListener('close', resolve, { once: true }); });
  return dialog.returnValue === READY;
}

let asking = null;

/** Oferece baixar o navegador que falta. Responde true quando ele estiver pronto e false se a janela for fechada. */
export function offerDownload(profile) {
  asking ??= ask(profile).finally(() => { asking = null; });
  return asking;
}
