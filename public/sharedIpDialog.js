import { $ } from './ui.js';

const ANSWERS = { 'shared-ip-open': 'open', 'shared-ip-change': 'change', 'shared-ip-cancel': '' };

/**
 * Avisa que o perfil vai sair pelo mesmo IP de outro. Responde "open", "change" (trocar o proxy) ou null.
 * `blocked`: a opção de não abrir está ligada. `many`: a resposta vale para os outros selecionados.
 */
export function askSharedIp(name, message, { blocked = false, many = false } = {}) {
  const dialog = $('shared-ip-dialog');
  for (const [id, answer] of Object.entries(ANSWERS)) $(id).onclick = () => dialog.close(answer);
  $('shared-ip-title').textContent = blocked ? 'Perfil não aberto: IP repetido' : 'Atenção: IP repetido';
  $('shared-ip-text').textContent = `${name}: ${message}`;
  $('shared-ip-open').hidden = blocked;
  $('shared-ip-open').textContent = many ? 'Abrir todos mesmo assim' : 'Abrir mesmo assim';
  $('shared-ip-change').hidden = many;
  $('shared-ip-note').textContent = blocked
    ? 'Você escolheu não abrir perfis com IP repetido. Para mudar, vá em Proxies.'
    : `${many ? 'A resposta vale para todos os selecionados com IP repetido. ' : ''}Para o programa nunca abrir nesse caso, ligue a opção em Proxies.`;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue || null), { once: true }); // Esc = cancelar
  });
}
