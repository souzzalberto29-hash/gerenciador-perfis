/** Peças usadas pelas duas telas. Texto sempre por textContent, nunca innerHTML. */
export const $ = (id) => document.getElementById(id);

let leaving = false;
/** Uma vez só: vários pedidos são recusados juntos, e cada ida nova cancelaria a anterior. */
export function goToSignIn() {
  if (leaving) return;
  leaving = true;
  location.replace('entrar.html');
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Sem conexão com o servidor. Confira se o npm start está rodando.');
  }
  const data = await res.json();
  if (data.error?.code === 'LOGIN_REQUIRED') goToSignIn();
  if (!res.ok) throw Object.assign(new Error(data.error.message), { code: data.error.code });
  return data;
}

export function showError(element, error) {
  element.textContent = error?.message ?? '';
  element.hidden = !error;
}

export function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text; // nunca innerHTML: nomes e tags são texto livre
  td.className = className;
  return td;
}

const SVG = 'http://www.w3.org/2000/svg';

/** Desenho do icons.svg. É decorativo: quem dá o nome é o texto ou o aria-label do botão. */
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `icons.svg#${name}`);
  svg.append(use);
  return svg;
}

export function button(label, action, { disabled = false, className = '' } = {}) {
  const el = document.createElement('button');
  Object.assign(el, { type: 'button', textContent: label, disabled, className });
  el.dataset.action = action;
  return el;
}

export function actionsCell(...buttons) {
  const td = document.createElement('td');
  const group = document.createElement('div');
  group.className = 'actions';
  group.append(...buttons);
  td.append(group);
  return td;
}

/** O botão de três pontos no fim da linha. */
export function moreButton() {
  const more = button('', 'menu', { className: 'square plain' });
  more.setAttribute('aria-label', 'Mais opções');
  more.append(icon('more'));
  return more;
}

/** Abre o menu embaixo do botão, sem sair da janela. */
export function showMenu(menu, target) {
  menu.showPopover();
  const box = target.getBoundingClientRect();
  menu.style.left = `${Math.max(8, box.right - menu.offsetWidth)}px`;
  menu.style.top = `${Math.min(box.bottom + 4, window.innerHeight - menu.offsetHeight - 8)}px`;
  menu.querySelector('button').focus();
}

/** Redesenhar troca os botões: devolve o foco para quem usa teclado. */
export function replaceRows(tbody, rows) {
  const focused = tbody.contains(document.activeElement) ? document.activeElement.closest('[data-action]') : null;
  const key = focused && [focused.closest('tr').dataset.id, focused.dataset.action];
  tbody.replaceChildren(...rows);
  if (key) tbody.querySelector(`tr[data-id="${key[0]}"] [data-action="${key[1]}"]`)?.focus();
}

export const splitTags = (text) => text.split(',').map((tag) => tag.trim()).filter(Boolean);

/** Envia um formulário de janela: trava o botão, mostra o erro nela e fecha se der certo. */
export function onSubmit(form, action) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = form.querySelector('[type="submit"]');
    const error = form.querySelector('[role="alert"]');
    showError(error, null);
    submit.disabled = true;
    try {
      await action();
    } catch (reason) {
      showError(error, reason);
    } finally {
      submit.disabled = false;
    }
  });
  form.querySelector('[data-close]').addEventListener('click', () => form.closest('dialog').close());
}
