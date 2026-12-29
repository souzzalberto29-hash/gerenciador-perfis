import { $, api, showError } from './ui.js';

const form = $('support-form');
const { message } = form.elements;

/** O rascunho fica: quem fechou sem querer não escreve tudo de novo. */
export function openSupport(text) {
  if (text) message.value = text;
  showError($('support-error'), null);
  $('support-sent').hidden = true;
  $('support').showModal();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = form.querySelector('[type="submit"]');
  showError($('support-error'), null);
  $('support-sent').hidden = true;
  submit.disabled = true;
  try {
    await api('POST', '/account/support', { message: message.value });
    message.value = '';
    $('support-sent').hidden = false;
  } catch (error) {
    showError($('support-error'), error);
  } finally {
    submit.disabled = false;
  }
});
$('support-open').addEventListener('click', () => openSupport());
form.querySelector('[data-close]').addEventListener('click', () => $('support').close());
