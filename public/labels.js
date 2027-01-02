import { tagBadge, tagColors } from './tagColors.js';
import { $, actionsCell, api, button, cell, moreButton, onSubmit, replaceRows, showError, showMenu } from './ui.js';

const NO_GROUP = 'Sem grupo';

/** Tudo o que muda entre a aba Grupos e a aba Tags. */
const TEXT = {
  group: {
    column: 'Grupo', create: 'Novo grupo', edit: 'Editar grupo', name: 'Nome do grupo', example: 'Exemplo: Cliente João',
    about: 'Grupos são como pastas: cada perfil fica em um só. Use para separar por cliente ou por projeto.',
    empty: 'Nenhum grupo ainda. Clique em "Novo grupo" e escolha os perfis.',
    note: 'Cada perfil fica em um grupo só. Quem já está em outro sai dele.',
    remove: (name) => `Apagar o grupo "${name}"? Os perfis dele continuam, só ficam sem grupo.`,
  },
  tag: {
    column: 'Tag', create: 'Nova tag', edit: 'Editar tag', name: 'Nome da tag', example: 'Exemplo: aquecendo',
    about: 'Tags são etiquetas: um perfil pode ter várias. Use para marcar a situação, como "aquecendo" ou "bloqueada".',
    empty: 'Nenhuma tag ainda. Clique em "Nova tag" e escolha os perfis.',
    note: 'Um perfil pode ter várias tags. As outras dele não mudam.',
    remove: (name) => `Apagar a tag "${name}"? Os perfis dela continuam.`,
  },
};

const form = $('label-form');
const read = (profile, kind) => (kind === 'group' ? [profile.group_name] : profile.tags);

let kind = 'group';
let profiles = [];
/** O grupo ou a tag com o menu, ou a janela, aberta. null = criando */
let current = null;
/** Avisa a tela de perfis: (kind, nome antigo, nome novo ou null) */
let changed = async () => {};

/** Abas Grupos e Tags: quantos perfis em cada um. */
export function renderLabels(list, tab, byText) {
  profiles = list;
  kind = tab === 'groups' ? 'group' : 'tag';
  const text = TEXT[kind];
  const counts = new Map();
  for (const profile of profiles) {
    for (const name of read(profile, kind)) {
      const count = counts.get(name) ?? { total: 0, open: 0 };
      count.total += 1;
      if (profile.status !== 'closed') count.open += 1;
      counts.set(name, count);
    }
  }
  if (counts.size === 1) counts.delete(''); // só "Sem grupo" é o mesmo que nenhum grupo
  $('label-about').textContent = text.about;
  $('new-label').textContent = text.create;
  $('new-label').disabled = !profiles.length;
  $('summary-kind').textContent = text.column;
  const colors = kind === 'tag' ? tagColors(counts.keys()) : null;
  replaceRows($('summary-rows'), [...counts].sort(([a], [b]) => byText(a, b)).map(([name, count]) => {
    const tr = document.createElement('tr');
    tr.dataset.id = name;
    const operation = actionsCell(button('Ver perfis', 'show'), ...(name ? [moreButton()] : []));
    operation.className = 'operation';
    const label = cell(colors && name ? '' : name || NO_GROUP, 'name');
    if (colors && name) label.append(tagBadge(name, colors));
    tr.append(label, cell(count.total, ''), cell(count.open, ''), operation);
    return tr;
  }));
  $('summary-empty').hidden = counts.size > 0;
  $('summary-empty').textContent = profiles.length ? text.empty : 'Nenhum perfil ainda. Crie um perfil primeiro.';
}

function openEditor(name) {
  current = name;
  const text = TEXT[kind];
  form.reset();
  $('label-title').textContent = name === null ? text.create : text.edit;
  $('label-name').textContent = text.name;
  $('label-note').textContent = text.note;
  Object.assign(form.elements.label, { value: name ?? '', placeholder: text.example });
  $('label-profiles').replaceChildren(...profiles.map((profile) => {
    const row = document.createElement('label');
    row.className = 'check';
    const box = document.createElement('input');
    Object.assign(box, { type: 'checkbox', value: profile.id, checked: name !== null && read(profile, kind).includes(name) });
    const other = kind === 'group' && profile.group_name && profile.group_name !== name ? ` (está em ${profile.group_name})` : '';
    row.append(box, ` ${profile.number}. ${profile.name}${other}`);
    return row;
  }));
  showError(form.querySelector('[role="alert"]'), null);
  $('label-editor').showModal();
}

/** `onShow(kind, nome)` mostra os perfis; `onChange(kind, antes, depois)` atualiza a tela; `run` mostra o erro no topo. */
export function startLabels({ onShow, onChange, run }) {
  changed = onChange;
  $('new-label').addEventListener('click', () => openEditor(null));
  $('summary-rows').addEventListener('click', ({ target }) => {
    const pressed = target.closest('button');
    if (!pressed) return;
    const { id } = pressed.closest('tr').dataset;
    if (pressed.dataset.action === 'show') return onShow(kind, id);
    current = id;
    showMenu($('label-menu'), pressed);
  });
  $('label-menu').addEventListener('click', ({ target }) => {
    const action = target.closest('button')?.dataset.action;
    if (!action) return;
    $('label-menu').hidePopover();
    const [what, name] = [kind, current];
    if (action === 'edit') return openEditor(name);
    if (!confirm(TEXT[what].remove(name))) return;
    run(async () => {
      await api('PUT', '/labels', { kind: what, from: name });
      await changed(what, name, null);
    });
  });
}

onSubmit(form, async () => {
  const [what, before] = [kind, current];
  const ids = [...$('label-profiles').querySelectorAll('input:checked')].map((box) => box.value);
  const name = form.elements.label.value.trim();
  await api('PUT', '/labels', { kind: what, from: before, to: name, profile_ids: ids });
  $('label-editor').close();
  await changed(what, before, name);
});
