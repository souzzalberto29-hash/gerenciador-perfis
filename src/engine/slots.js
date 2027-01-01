/**
 * Combinações dos perfis novos em notebook com placa Intel.
 *
 * O Fingerprint.com junta perfis do mesmo PC olhando núcleos, memória e toque; o modelo da placa e o
 * tamanho da tela não bastam para separar. Aqui cada combinação é uma das que ele separou sem acusar
 * (docs/separacao-entre-perfis.md). O perfil recebe uma ao ser criado, a menos usada, e fica com ela.
 *
 * TABELA CONGELADA, como as de identity.js: a posição é gravada no perfil. Para mudar, acrescente no fim.
 */
const iris = (id) => ({ id, name: 'Intel(R) Iris(R) Xe Graphics' });
const uhd = (id) => ({ id, name: 'Intel(R) UHD Graphics' });
const slot = (threads, memory, gpus, extra = {}) => ({ threads, memory, gpus, ...extra });

export const SLOTS = [
  slot(12, 16, [uhd('9A60'), iris('46A8'), iris('A7A1')]),
  slot(8, 16, [iris('9A49')], { touch: true }),
  slot(12, 8, [iris('46A8'), iris('A7A1')], { touch: true }),
  // Com tela maior que a comum, a nota de adulterado sobe.
  slot(20, 16, [iris('A7A0'), iris('46A6')], { touch: true, commonScreen: true }),
  slot(16, 16, [uhd('9A60'), iris('46A6'), iris('A7A0')]),
  slot(24, 16, [uhd('A788')]),
  slot(12, 32, [uhd('9A60'), iris('A7A1')]),
  slot(16, 32, [uhd('9A60')]),
];

export const isSlot = (value) => Number.isInteger(value) && value >= 0 && value < SLOTS.length;

/** Um perfil antigo, sem combinação, também ocupa um dos grupos que o site enxerga. */
function groupOf({ identity_slot: saved, hardware_identity: snapshot }) {
  if (isSlot(saved)) return saved;
  if (!snapshot?.pc.laptop || snapshot.pc.maker !== 'intel') return null;
  const { threads, memory } = snapshot.identity;
  const same = SLOTS.findIndex((item) => !item.touch && item.threads === threads && item.memory === memory);
  return same >= 0 ? same : 0; // os demais caem no grupo mais comum
}

/** A combinação menos usada pelos perfis que já existem; no empate, a primeira. */
export function leastUsedSlot(profiles) {
  const uses = SLOTS.map(() => 0);
  for (const profile of profiles) {
    const group = groupOf(profile);
    if (group !== null) uses[group] += 1;
  }
  return uses.indexOf(Math.min(...uses));
}
