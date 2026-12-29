import { $, api, goToSignIn, showError } from './ui.js';

const REFRESH_MS = 15000;

/** A conta no menu lateral. Sem login configurado, nada aparece. */
async function refresh() {
  const account = await api('GET', '/account');
  if (!account.enabled) return false;
  if (account.status === 'signed_out') {
    goToSignIn();
    return false;
  }
  $('account').hidden = false;
  $('account-email').textContent = account.email;
  $('account-limit').textContent = `Até ${account.max_profiles} perfis`;
  $('account-link').href = account.links.account;
  $('support-open').hidden = false;
  $('support-email').textContent = account.email;
  $('support-whatsapp').href = account.links.support;
  $('account-warning').textContent = account.message ?? '';
  $('account-warning').hidden = !account.message;
  return true;
}

async function poll() {
  let again = true;
  try {
    again = await refresh();
  } catch {
    // A lista de perfis já avisa que o programa não responde.
  }
  if (again) setTimeout(poll, REFRESH_MS);
}
poll();

$('sign-out').addEventListener('click', async () => {
  const button = $('sign-out');
  button.disabled = true;
  try {
    const { open } = await api('GET', '/account');
    if (open && !confirm(`Sair fecha ${open === 1 ? 'o perfil aberto' : `os ${open} perfis abertos`}. Os logins ficam salvos. Sair agora?`)) return;
    await api('POST', '/account/logout');
    goToSignIn();
  } catch (error) {
    showError($('message'), error);
  } finally {
    button.disabled = false;
  }
});
