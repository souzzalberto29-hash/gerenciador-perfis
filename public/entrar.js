import { $, api, showError } from './ui.js';

const form = $('sign-in');
const error = form.querySelector('[role="alert"]');
const goHome = () => location.replace('/');

try {
  const account = await api('GET', '/account');
  if (!account.enabled || account.status !== 'signed_out') goHome();
  else {
    $('sign-up').href = account.links.sign_up;
    $('forgot').href = account.links.forgot_password;
    $('help').href = account.links.support;
  }
} catch (reason) {
  showError(error, reason);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = form.querySelector('[type="submit"]');
  showError(error, null);
  submit.disabled = true;
  submit.textContent = 'Entrando...';
  try {
    await api('POST', '/account/login', { email: form.elements.email.value, password: form.elements.password.value });
    goHome();
  } catch (reason) {
    showError(error, reason);
    submit.disabled = false;
    submit.textContent = 'Entrar';
  }
});
