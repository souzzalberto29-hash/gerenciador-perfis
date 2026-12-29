import path from 'node:path';

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d|conin\$|conout\$)(\.|$)/i;

/** Um nome só, sem truque: nem "..", nem "C:", nem nome especial do Windows. */
export function isSafeName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255
    && !/[\\/:*?"<>|\u0000-\u001f]/.test(name)
    && !/[. ]$/.test(name) // o Windows ignora ponto e espaço no fim: "..." e ".. " viram outra coisa
    && !RESERVED.test(name);
}

export function isSafeRelative(relative) {
  return typeof relative === 'string' && relative.length <= 4096 && relative.split('/').every(isSafeName);
}

/** Caminho dentro de root, ou erro. Nada que venha de um manifesto deve ser usado sem passar aqui. */
export function resolveInside(root, relative) {
  const base = path.resolve(root);
  const full = path.resolve(base, relative);
  if (!isSafeRelative(relative) || !full.startsWith(base + path.sep)) throw new Error('Caminho fora da pasta permitida');
  return full;
}

/** Diz se child é a própria pasta parent ou está dentro dela. */
export function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
