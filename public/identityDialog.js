import { $ } from './ui.js';

const ANSWERS = { 'identity-keep': 'keep', 'identity-adapt': 'adapt', 'identity-cancel': '' };
let waiting = Promise.resolve();

function show(name, message) {
  const dialog = $('identity-dialog');
  for (const [id, answer] of Object.entries(ANSWERS)) $(id).onclick = () => dialog.close(answer);
  $('identity-text').textContent = `${name}: ${message}`;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue || null), { once: true }); // Esc = cancelar
  });
}

/** Pergunta o que fazer com a identidade. Responde "keep", "adapt" ou null. Uma pergunta por vez. */
export function askIdentity(name, message) {
  waiting = waiting.then(() => show(name, message));
  return waiting;
}
