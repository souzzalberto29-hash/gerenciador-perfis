import { $, api, showError } from './ui.js';

const form = $('appearance-form');
const root = document.documentElement;

/** O /appearance.js já pôs as escolhas na página, antes de ela aparecer. */
function mark() {
  form.elements.theme.value = root.dataset.theme;
  form.elements.accent.value = root.dataset.accent;
}

$('appearance-open').addEventListener('click', () => {
  mark();
  showError($('appearance-error'), null);
  $('appearance').showModal();
});

// Muda na hora. Se não der para guardar, volta ao que estava.
form.addEventListener('change', async ({ target }) => {
  showError($('appearance-error'), null);
  try {
    Object.assign(root.dataset, await api('PUT', '/appearance', { [target.name]: target.value }));
  } catch (error) {
    showError($('appearance-error'), error);
  }
  mark();
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  $('appearance').close();
});
