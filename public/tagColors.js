/** Quantas cores existem no style.css: .tag[data-color="0"] até "7". */
export const TAG_COLORS = 8;

function preferred(name) {
  let sum = 0;
  for (const char of name.toLowerCase()) sum = (sum * 31 + char.codePointAt(0)) % 100003;
  return sum % TAG_COLORS;
}

/**
 * A cor de cada tag sai do nome dela. Se outra já pegou essa cor, vai para a próxima livre:
 * até 8 tags, nenhuma repete. Devolve Map nome -> número da cor.
 */
export function tagColors(names) {
  const colors = new Map();
  let used = new Set();
  for (const name of [...new Set(names)].sort()) {
    if (used.size === TAG_COLORS) used = new Set();
    let color = preferred(name);
    while (used.has(color)) color = (color + 1) % TAG_COLORS;
    used.add(color);
    colors.set(name, color);
  }
  return colors;
}

/** A etiqueta colorida. Texto por textContent: o nome é texto livre. */
export function tagBadge(name, colors) {
  const badge = document.createElement('span');
  badge.className = 'tag';
  badge.textContent = name;
  badge.dataset.color = colors.get(name) ?? preferred(name);
  return badge;
}
