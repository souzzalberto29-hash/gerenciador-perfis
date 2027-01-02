import { ConflictError, NotFoundError, ValidationError } from '../utils/errors.js';

/** Cada perfil fica em um grupo só, e pode ter várias tags. */
const KINDS = {
  group: {
    one: 'um grupo',
    read: (profile) => (profile.group_name ? [profile.group_name] : []),
    write: ({ tags }, names) => ({ group_name: names.at(-1) ?? '', tags }),
  },
  tag: {
    one: 'uma tag',
    read: (profile) => profile.tags,
    write: ({ group_name }, names) => ({ group_name, tags: names }),
  },
};

const same = (a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'accent' }) === 0;

function readName(name, kind) {
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('Escreva o nome');
  if (kind === 'tag' && name.includes(',')) throw new ValidationError('O nome da tag não pode ter vírgula');
  return name.trim();
}

/**
 * Cria, renomeia, troca os perfis ou apaga um grupo ou uma tag. Eles só existem nos perfis:
 * por isso não há grupo vazio. Devolve só os perfis que mudam, já com `group_name` e `tags` novos.
 *
 * @param {object[]} profiles os que não estão na lixeira
 * @param {object[]} trashed os da lixeira: acompanham o nome, mas não entram nem saem por profile_ids
 * @param {{ kind: 'group'|'tag', from?: string|null, to?: string|null, profile_ids?: string[] }} change
 *   sem `from` cria; sem `to` apaga; `profile_ids` são todos os perfis que ficam com ele
 */
export function planLabelChange(profiles, trashed, { kind, from = null, to = null, profile_ids: ids } = {}) {
  if (!Object.hasOwn(KINDS, kind)) throw new ValidationError('kind deve ser group ou tag');
  const { one, read, write } = KINDS[kind];
  if (from === null && to === null) throw new ValidationError('Envie from, to ou os dois');
  if (from !== null && !profiles.some((p) => read(p).includes(from))) throw new NotFoundError('Ele não existe mais. Atualize a tela.');

  const name = to === null ? null : readName(to, kind);
  if (name !== null) {
    const taken = profiles.flatMap(read).find((other) => other !== from && same(other, name));
    if (taken) throw new ConflictError(`Já existe ${one} com o nome "${taken}"`, 'NAME_IN_USE');
    if (ids === undefined && from === null) throw new ValidationError('Escolha pelo menos um perfil');
  }
  if (ids !== undefined) {
    if (!Array.isArray(ids)) throw new ValidationError('profile_ids deve ser uma lista');
    if (name !== null && !ids.length) throw new ValidationError('Escolha pelo menos um perfil');
    const known = new Set(profiles.map((p) => p.id));
    if (ids.some((id) => !known.has(id))) throw new NotFoundError('Um dos perfis não existe mais. Atualize a tela.');
  }

  const change = (profile, stays) => {
    const names = read(profile);
    const next = [...new Set(names.flatMap((label) => (label === from ? (stays && name !== null ? [name] : []) : [label])))];
    if (stays && name !== null && !next.includes(name)) next.push(name);
    return JSON.stringify(next) === JSON.stringify(names) ? null : { id: profile.id, ...write(profile, next) };
  };
  const has = (profile) => from !== null && read(profile).includes(from);
  return [
    ...profiles.map((p) => change(p, ids === undefined ? has(p) : ids.includes(p.id))),
    ...trashed.filter(has).map((p) => change(p, true)),
  ].filter(Boolean);
}
