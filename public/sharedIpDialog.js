import { $ } from './ui.js';

const ANSWERS = { 'shared-ip-open': 'open', 'shared-ip-change': 'change', 'shared-ip-cancel': '' };

/**
 * Avisa que o perfil vai sair pelo mesmo IP de outro. Responde "open", "change" (trocar o proxy) ou null.
 * `blocked`: a opção de não abrir está ligada. `bare`: o perfil está sem proxy, e aí a opção não vale. `many`: a resposta vale para os outros selecionados.
 */
export function askSharedIp(name, message, { blocked = false, bare = false, many = false } = {}) {
  const dialog = $('shared-ip-dialog');
  for (const [id, answer] of Object.entries(ANSWERS)) $(id).onclick = () => dialog.close(answer);
  $('shared-ip-title').textContent = blocked ? 'Perfil não aberto: IP repetido' : 'Atenção: IP repetido';
  $('shared-ip-text').textContent = `${name}: ${message}`;
  $('shared-ip-open').hidden = blocked;
  $('shared-ip-open').textContent = many ? 'Abrir todos mesmo assim' : 'Abrir mesmo assim';
  $('shared-ip-change').hidden = many;
  const option = bare ? 'Em perfis sem proxy, o programa só avisa.' : 'Para o programa nunca abrir nesse caso, ligue a opção em Proxies.';
  $('shared-ip-note').textContent = blocked
    ? 'O programa não abre perfis com proxy de IP repetido. Para mudar, vá em Proxies.'
    : `${many ? 'A resposta vale para todos os selecionados com IP repetido. ' : ''}${option}`;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue || null), { once: true }); // Esc = cancelar
  });
}
