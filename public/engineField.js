import { create, downloadPanel, FINGERPRINT } from './engineDownload.js';
import { $, api } from './ui.js';

/** O Chromium que vem no programa. Não é oferecido: só aparece em perfil que já o usa, e em desenvolvimento. */
const STANDARD = 'playwright';
/** O que se ganha e o que se perde com cada um. */
const TRADE = {
  [STANDARD]: 'Os sites conseguem perceber que é automatizado.',
  [FINGERPRINT]: 'Os sites não veem que é automatizado, e tela, processador, memória e placa variam entre os perfis. Em troca, recebe correções de segurança com atraso.',
};

const major = (version) => Number(version?.split('.')[0]);

/** Nome curto para a lista de perfis. */
export const engineName = (engine) => (engine === FINGERPRINT ? 'Clearcote' : 'Chromium');

const label = create('label', { textContent: 'Navegador ' });
const select = create('select', { name: 'engine' });
const trade = create('small', { id: 'engine-trade' });
const note = create('small', { id: 'engine-note' });
const updating = create('small', { id: 'engine-updating' });
const outdated = create('small', { id: 'engine-outdated', className: 'bad' });
const panel = downloadPanel({
  buttonText: 'Baixar navegador',
  missingText: 'Falta baixar este navegador. É só uma vez, e serve para todos os perfis. Você pode salvar o perfil antes de terminar.',
  isOpen: () => $('editor').open,
  onChange: (next) => { engine = next; render(); },
});
select.setAttribute('aria-describedby', `${trade.id} ${note.id} ${updating.id} ${outdated.id}`);
label.append(select);
$('engine-field').append(label, trade, note, updating, outdated, panel.root);

let profile;
let engine;

/** Com BROWSER_ENGINE no .env, ou fora do Windows, a API não recomenda nenhum: é ambiente de desenvolvimento. */
const inDevelopment = () => !engine.recommended_engine;

/**
 * O navegador só abre uma pasta usada por versão igual ou mais antiga que a dele.
 * Sem a versão gravada, um perfil que já abriu usou o Chromium.
 */
function usedOnNewer() {
  const last = major(profile?.engine_version);
  return last > major(engine.version) || Boolean(!last && profile?.last_opened_at);
}

function noteText() {
  const version = major(engine.version);
  if (profile && profile.status !== 'closed') return 'Feche o perfil para trocar o navegador.';
  if (select.value === STANDARD) {
    if (usedOnNewer()) return 'Os logins deste perfil estão guardados neste navegador. Para usar o Clearcote, crie um perfil novo.';
    return profile?.engine === FINGERPRINT
      ? `Atenção: depois de abrir no Chromium, que é mais novo, este perfil não abre mais no ${version}.`
      : '';
  }
  if (usedOnNewer()) {
    return `Atenção: este perfil já foi usado no Chromium (${major(profile.engine_version) || 161}) e não abre no ${version}, que é mais antigo. `
      + 'Os logins continuam guardados no Chromium. Para usar este navegador, crie um perfil novo.';
  }
  return '';
}

function updatingText() {
  return engine.state === 'idle'
    ? 'Há uma versão nova deste navegador. O programa vai baixar sozinho, e os perfis abrem normalmente enquanto isso.'
    : 'Baixando a versão nova deste navegador em segundo plano. Os perfis abrem normalmente enquanto isso.';
}

function render() {
  const fingerprint = select.value === FINGERPRINT;
  trade.textContent = TRADE[select.value];
  note.textContent = noteText();
  note.hidden = !note.textContent;
  note.className = note.textContent.startsWith('Atenção') ? 'bad' : '';
  updating.hidden = !fingerprint || !engine.update_version;
  updating.textContent = updating.hidden ? '' : updatingText();
  outdated.hidden = !fingerprint || !engine.outdated;
  outdated.textContent = `Atenção: este navegador está muito atrasado (${major(engine.version)}; o Chromium já está no ${major(engine.program_version)}). `
    + 'Faltam correções de segurança. Veja se há uma versão nova deste programa.';
  panel.root.hidden = !fingerprint || engine.installed;
}

select.addEventListener('change', render);

/** Prepara o campo para um perfil, ou para um novo se vier vazio. */
export async function fillEngine(current) {
  engine = await api('GET', '/engine');
  profile = current;
  // A recomendação é só para perfil novo: trocar um que já foi usado pode impedir que ele abra.
  const recommended = profile ? null : engine.recommended_engine;
  const options = [];
  if (inDevelopment()) {
    options.push(new Option('Chromium (testes)', STANDARD));
  } else if (profile && (profile.engine === STANDARD || usedOnNewer())) {
    // Perfil que já é dele. Só dá para escolher se os logins estão lá e o perfil foi trocado por engano.
    const option = new Option('Chromium (só neste perfil)', STANDARD);
    option.disabled = !usedOnNewer();
    options.push(option);
  }
  // Para um perfil que não abriria no Clearcote, a troca nem aparece.
  const stuck = !inDevelopment() && profile?.engine === STANDARD && usedOnNewer();
  if ((engine.available && !stuck) || profile?.engine === FINGERPRINT) {
    const name = `Clearcote ${major(engine.version)}`;
    options.push(new Option(recommended === FINGERPRINT ? `${name} (recomendado)` : name, FINGERPRINT));
  }
  select.replaceChildren(...options);
  select.value = profile?.engine ?? recommended ?? engine.default_engine;
  select.disabled = Boolean(profile) && profile.status !== 'closed';
  render();
  panel.show(engine);
}

/** Só entra no pedido se mudou: salvar outro campo não mexe no navegador. */
export function engineChange() {
  return select.value === profile?.engine ? {} : { engine: select.value };
}
