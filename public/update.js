import { api, showError } from './ui.js';

const REFRESH_MS = 15000;

/** Faixa no topo de qualquer tela, inclusive a de entrar, quando há versão nova já baixada. */
const bar = document.createElement('div');
bar.id = 'update';
bar.hidden = true;
const text = document.createElement('p');
text.setAttribute('role', 'status');
const error = document.createElement('p');
error.className = 'error';
error.setAttribute('role', 'alert');
error.hidden = true;
const install = Object.assign(document.createElement('button'), { type: 'button', className: 'primary', textContent: 'Instalar agora' });
bar.append(text, error, install);
document.body.prepend(bar);

const wait = document.createElement('dialog');
wait.id = 'updating';
wait.setAttribute('aria-labelledby', 'updating-title');
const title = Object.assign(document.createElement('h2'), { id: 'updating-title', textContent: 'Instalando a versão nova' });
wait.append(title, Object.assign(document.createElement('p'), {
  textContent: 'O programa vai fechar e abrir de novo sozinho em instantes. Seus perfis e logins continuam salvos.',
}));
wait.addEventListener('cancel', (event) => event.preventDefault()); // o Esc não interrompe a instalação
document.body.append(wait);

async function refresh() {
  const { version } = await api('GET', '/update');
  bar.hidden = !version;
  if (!version) return;
  const line = `Saiu uma versão nova: a ${version} está pronta para instalar. Se preferir, ela entra sozinha quando você fechar o programa.`;
  if (text.textContent !== line) text.textContent = line; // não repete o aviso no leitor de tela
}

async function poll() {
  try {
    await refresh();
  } catch {
    // A lista de perfis já avisa que o programa não responde.
  }
  if (!wait.open) setTimeout(poll, REFRESH_MS);
}
poll();

install.addEventListener('click', async () => {
  install.disabled = true;
  showError(error, null);
  try {
    const { open } = await api('GET', '/update');
    if (open && !confirm(`Instalar fecha ${open === 1 ? 'o perfil aberto' : `os ${open} perfis abertos`}. Os logins ficam salvos. Instalar agora?`)) return;
    await api('POST', '/update/install');
    wait.showModal();
  } catch (reason) {
    showError(error, reason);
  } finally {
    install.disabled = false;
  }
});
