import { create, downloadPanel, FINGERPRINT } from './engineDownload.js';
import { $, api } from './ui.js';

const STANDARD = 'playwright';
/** O que se ganha e o que se perde com cada um. */
const TRADE = {
  [STANDARD]: 'Os sites conseguem perceber que é automatizado.',
  [FINGERPRINT]: 'Os sites não veem que é automatizado, e tela, processador, memória e placa variam entre os perfis. Em troca, recebe correções de segurança com atraso.',
};

const major = (version) => Number(version?.split('.')[0]);

/** Nome curto para a lista de perfis. */
export const engineName = (engine) => (engine === FINGERPRINT ? 'Clearcote' : 'Navegador padrão');

const label = create('label', { textContent: 'Navegador ' });
const select = create('select', { name: 'engine' });
const trade = create('small', { id: 'engine-trade' });
const note = create('small', { id: 'engine-note' });
const outdated = create('small', { id: 'engine-outdated', className: 'bad' });
const panel = downloadPanel({
  buttonText: 'Baixar navegador',
  missingText: 'Falta baixar este navegador. É só uma vez, e serve para todos os perfis. Você pode salvar o perfil antes de terminar.',
  isOpen: () => $('editor').open,
  onChange: (next) => { engine = next; render(); },
});
select.setAttribute('aria-describedby', `${trade.id} ${note.id} ${outdated.id}`);
label.append(select);
$('engine-field').append(label, trade, note, outdated, panel.root);

let profile;
let engine;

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
  return '';
}

function render() {
  const fingerprint = select.value === FINGERPRINT;
  trade.textContent = TRADE[select.value];
  note.textContent = noteText();
  note.hidden = !note.textContent;
  note.className = note.textContent.startsWith('Atenção') ? 'bad' : '';
  outdated.hidden = !fingerprint || !engine.outdated;
  outdated.textContent = `Atenção: este navegador está muito atrasado (${major(engine.version)}; o padrão já está no ${major(engine.program_version)}). `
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
  const options = [new Option('Padrão', STANDARD)];
  if (engine.available || profile?.engine === FINGERPRINT) {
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
