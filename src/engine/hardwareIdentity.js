import { ConflictError, ValidationError } from '../utils/errors.js';
import { identityFor } from './identity.js';
import { FINGERPRINT_ENGINE } from './names.js';
import { readPc } from './pc.js';
import { requireSeed } from './seed.js';

/**
 * A identidade que o perfil mostrou na primeira abertura, guardada para não mudar com o PC.
 *
 *   identity  o que identityFor devolveu
 *   pc        o que ela respeitava ao ser criada: marca da placa e se era notebook
 *   kept_on   o PC em que a pessoa mandou manter mesmo sem combinar, para não perguntar de novo
 */

const CHOICES = ['ask', 'keep', 'adapt'];
const MAKERS = { intel: 'Intel', amd: 'AMD', nvidia: 'NVIDIA' };
const makerName = (maker) => MAKERS[maker] ?? 'desconhecida';
const percent = (scale) => `${Math.round(scale * 100)}%`;
const sizeText = ({ width, height }) => `${width}x${height}`;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isMaker = (value) => value === null || Object.hasOwn(MAKERS, value);

/** A barra de tarefas fica de fora: mudar de lugar não é mudar de PC. */
const pcKey = ({ maker, laptop, scale, screen }) => JSON.stringify([maker, laptop, scale, screen.width, screen.height]);

/** Confere e copia só os campos conhecidos: numa importação, o conteúdo vem de fora. */
export function parseSnapshot(value) {
  const { identity, pc, kept_on: keptOn = null } = isObject(value) ? value : {};
  const { threads, memory, touch, screen, gpu } = isObject(identity) ? identity : {};
  const validScreen = isObject(screen)
    && [screen.width, screen.height, screen.availWidth, screen.availHeight].every((side) => isInt(side, 100, 20000))
    && screen.availWidth <= screen.width && screen.availHeight <= screen.height
    && typeof screen.scale === 'number' && screen.scale >= 0.5 && screen.scale <= 5;
  const validGpu = gpu === null || (isObject(gpu) && gpu.maker !== null && isMaker(gpu.maker)
    && [gpu.vendor, gpu.renderer, gpu.architecture].every((text) => typeof text === 'string' && /^[\x20-\x7e]{1,200}$/.test(text)));
  if (!isInt(threads, 1, 256) || !isInt(memory, 1, 1024) || !validScreen || !validGpu
    || !(touch === undefined || touch === true)
    || !isObject(pc) || !isMaker(pc.maker) || typeof pc.laptop !== 'boolean' || (gpu?.maker ?? null) !== pc.maker
    || !(keptOn === null || (typeof keptOn === 'string' && keptOn.length <= 200))) {
    throw new ValidationError('hardware_identity inválida: use a que veio na exportação do perfil');
  }
  return {
    identity: {
      threads,
      memory,
      ...(touch && { touch }),
      screen: {
        width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight, scale: screen.scale,
      },
      gpu: gpu && { vendor: gpu.vendor, renderer: gpu.renderer, maker: gpu.maker, architecture: gpu.architecture },
    },
    pc: { maker: pc.maker, laptop: pc.laptop },
    kept_on: keptOn,
  };
}

const newSnapshot = (seed, pc, slot) => ({ identity: identityFor(seed, pc, slot), pc: { maker: pc.maker, laptop: pc.laptop }, kept_on: null });

/** O que um site conseguiria notar se a identidade guardada fosse usada neste PC. Vazio = combina. */
export function findConflicts({ identity, pc: original }, pc) {
  const conflicts = [];
  if (original.maker !== pc.maker) conflicts.push(`a placa de vídeo era ${makerName(original.maker)} e aqui é ${makerName(pc.maker)}`);
  if (Math.abs(identity.screen.scale - pc.scale) > 0.001) {
    conflicts.push(`a escala da tela era ${percent(identity.screen.scale)} e aqui é ${percent(pc.scale)}`);
  }
  // 1 de folga, como em identity.js.
  if (identity.screen.width + 1 < pc.screen.width || identity.screen.height + 1 < pc.screen.height) {
    conflicts.push(`a tela do perfil é ${sizeText(identity.screen)}, menor que a daqui, ${sizeText(pc.screen)}`);
  }
  if (original.laptop !== pc.laptop) conflicts.push(original.laptop ? 'era um notebook e aqui é um computador de mesa' : 'era um computador de mesa e aqui é um notebook');
  return conflicts;
}

export function parseChoice(choice) {
  if (choice !== undefined && !CHOICES.includes(choice)) throw new ValidationError(`identity deve ser ${CHOICES.join(', ')}`);
  return choice;
}

/**
 * Decide com que identidade o perfil abre neste PC.
 *
 * @param {'ask'|'keep'|'adapt'|undefined} choice
 *   ask    recusa com IDENTITY_CHANGED se a guardada não combina com este PC
 *   keep   usa a guardada mesmo assim, e não pergunta mais neste PC
 *   adapt  troca a guardada por uma nova, deste PC
 *   vazio  se não combina, adapta só nesta abertura e preserva a guardada: é o que a API sempre fez
 * @returns {{ identity: object|null, save: object|null }} `save` só deve ser gravado depois que o navegador abrir
 */
export function resolveIdentity(profile, pc, choice) {
  const seed = requireSeed(profile);
  const { hardware_identity: saved, identity_slot: slot } = profile;
  if (!saved || choice === 'adapt') {
    const snapshot = newSnapshot(seed, pc, slot);
    return { identity: snapshot.identity, save: snapshot };
  }
  const conflicts = findConflicts(saved, pc);
  if (!conflicts.length || saved.kept_on === pcKey(pc)) return { identity: saved.identity, save: null };
  if (choice === 'keep') return { identity: saved.identity, save: { ...saved, kept_on: pcKey(pc) } };
  if (choice === 'ask') throw new ConflictError(`Este computador ou monitor é diferente do original deste perfil: ${conflicts.join('; ')}.`, 'IDENTITY_CHANGED');
  return { identity: identityFor(seed, pc, slot), save: null };
}

/** O mesmo, lendo este PC. Só o Clearcote tem identidade; nos outros navegadores não faz nada. */
export async function prepareIdentity(profile, choice, read = readPc) {
  if (profile.engine !== FINGERPRINT_ENGINE) return { identity: null, save: null, pc: null };
  const pc = await read();
  return { ...resolveIdentity(profile, pc, choice), pc };
}
