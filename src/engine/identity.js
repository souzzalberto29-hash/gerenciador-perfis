import { createHash } from 'node:crypto';
import { SLOTS } from './slots.js';

/**
 * Identidade do perfil: tela, processador, memória e placa, sempre os mesmos para a mesma semente.
 *
 * TABELAS CONGELADAS. Mudar um valor, um peso ou o texto de uma chave troca a identidade de perfis
 * que já existem. Acrescentar uma linha também: parte dos perfis passaria para ela.
 * O teste identity.test.js guarda os resultados e falha se isso acontecer.
 *
 * Só entram placas da geração que o Clearcote declara no WebGPU para cada marca (ver GENERATION),
 * e só combinações de processador, memória e placa que foram vendidas juntas.
 */
const iris = (id) => ({ id, name: 'Intel(R) Iris(R) Xe Graphics' });
const machine = (gpu, threads, memories) => memories.map((memory) => ({ gpu, threads, memory }));

const MACHINES = {
  intel: {
    laptop: [
      ...machine(iris('9A49'), 8, [8, 16]),
      ...machine({ id: '9A60', name: 'Intel(R) UHD Graphics' }, 12, [8, 16]),
      ...machine({ id: '9A60', name: 'Intel(R) UHD Graphics' }, 16, [16, 32]),
      ...machine(iris('46A6'), 16, [16]),
      ...machine(iris('46A6'), 20, [16, 32]),
      ...machine(iris('46A8'), 12, [8, 16]),
      ...machine(iris('A7A0'), 16, [16]),
      ...machine(iris('A7A0'), 20, [16, 32]),
      ...machine(iris('A7A1'), 12, [8, 16]),
    ],
    desktop: [
      ...machine({ id: '4692', name: 'Intel(R) UHD Graphics 730' }, 8, [8, 16]),
      ...machine({ id: '4692', name: 'Intel(R) UHD Graphics 730' }, 12, [8, 16]),
      ...machine({ id: '4680', name: 'Intel(R) UHD Graphics 770' }, 12, [16]),
      ...machine({ id: '4680', name: 'Intel(R) UHD Graphics 770' }, 20, [16, 32]),
      ...machine({ id: 'A780', name: 'Intel(R) UHD Graphics 770' }, 20, [16, 32]),
      ...machine({ id: 'A780', name: 'Intel(R) UHD Graphics 770' }, 24, [32]),
    ],
  },
  nvidia: {
    laptop: [
      ...machine({ id: '25A2', name: 'NVIDIA GeForce RTX 3050 Laptop GPU' }, 12, [8, 16]),
      ...machine({ id: '25A2', name: 'NVIDIA GeForce RTX 3050 Laptop GPU' }, 16, [16]),
      ...machine({ id: '2520', name: 'NVIDIA GeForce RTX 3060 Laptop GPU' }, 16, [16, 32]),
    ],
    desktop: [
      ...machine({ id: '2507', name: 'NVIDIA GeForce RTX 3050' }, 12, [16]),
      ...machine({ id: '2503', name: 'NVIDIA GeForce RTX 3060' }, 12, [16, 32]),
      ...machine({ id: '2504', name: 'NVIDIA GeForce RTX 3060' }, 12, [16]),
      ...machine({ id: '2504', name: 'NVIDIA GeForce RTX 3060' }, 16, [16, 32]),
      ...machine({ id: '2489', name: 'NVIDIA GeForce RTX 3060 Ti' }, 16, [16, 32]),
      ...machine({ id: '2484', name: 'NVIDIA GeForce RTX 3070' }, 16, [16, 32]),
    ],
  },
  amd: {
    laptop: machine({ id: '1681', name: 'AMD Radeon(TM) Graphics' }, 12, [8, 16])
      .concat(machine({ id: '1681', name: 'AMD Radeon(TM) Graphics' }, 16, [16, 32])),
    desktop: [
      ...machine({ id: '73FF', name: 'AMD Radeon RX 6600' }, 12, [16, 32]),
      ...machine({ id: '73FF', name: 'AMD Radeon RX 6600' }, 16, [16, 32]),
      ...machine({ id: '73DF', name: 'AMD Radeon RX 6700 XT' }, 12, [16, 32]),
      ...machine({ id: '73DF', name: 'AMD Radeon RX 6700 XT' }, 16, [16, 32]),
    ],
  },
};

/** Marca no WebGL e geração no WebGPU, como o Chrome escreve. O Clearcote sozinho diz "gen-12-lp", que não existe. */
const GENERATION = {
  intel: { vendor: 'Google Inc. (Intel)', label: 'Intel', architecture: 'gen-12lp' },
  nvidia: { vendor: 'Google Inc. (NVIDIA)', label: 'NVIDIA', architecture: 'ampere' },
  amd: { vendor: 'Google Inc. (AMD)', label: 'AMD', architecture: 'rdna-2' },
};

/** Monitores em pixels físicos. `weight` é quantas chances cada um tem. */
const MONITORS = {
  laptop: [
    { width: 1920, height: 1080, weight: 6 },
    { width: 1920, height: 1200, weight: 2 },
    { width: 2560, height: 1600, weight: 2 },
    { width: 2560, height: 1440, weight: 1 },
  ],
  desktop: [
    { width: 1920, height: 1080, weight: 6 },
    { width: 2560, height: 1440, weight: 3 },
    { width: 3840, height: 2160, weight: 1 },
  ],
};

const ticket = (seed, key) => createHash('sha256').update(`${seed}:${key}`).digest().readUInt32BE(0);

/**
 * Cada opção tira um número a partir da semente e vence o menor. Assim, retirar as opções que não
 * servem neste PC só muda a escolha de quem tinha uma delas.
 */
function pick(seed, options, keyOf) {
  let best = null;
  for (const option of options) {
    for (let i = 0; i < (option.weight ?? 1); i += 1) {
      const number = ticket(seed, `${keyOf(option)}#${i}`);
      if (!best || number < best.number) best = { number, option };
    }
  }
  return best?.option ?? null;
}

/**
 * @param {number} seed
 * @param {import('./pc.js').describePc} pc  o que os sites conseguem medir de verdade e a identidade precisa respeitar:
 *   a marca da placa que desenha, a escala da tela (aparece na espessura das bordas), se há bateria,
 *   e o tamanho da tela (uma janela maximizada não pode ser maior que a tela declarada)
 * @param {number|null} slot  a combinação dos perfis novos (slots.js). Só vale em notebook com placa Intel
 */
export function identityFor(seed, { maker, laptop, scale, screen, taskbar }, slot = null) {
  const kind = laptop ? 'laptop' : 'desktop';
  const chosen = laptop && maker === 'intel' ? SLOTS[slot] : undefined;
  const machines = chosen ? chosen.gpus.map((gpu) => ({ ...chosen, gpu })) : MACHINES[maker ?? 'intel'][kind];
  const { gpu, threads, memory } = pick(seed, machines, (m) => `pc:${m.gpu.id}/${m.threads}/${m.memory}`);
  const monitors = MONITORS[kind]
    .filter(({ width }) => !chosen?.commonScreen || width === 1920)
    .map((m) => ({ ...m, css: { width: Math.round(m.width / scale), height: Math.round(m.height / scale) } }))
    // 1 de folga: em 175% o Windows e esta conta podem arredondar para lados diferentes.
    .filter(({ css }) => css.width + 1 >= screen.width && css.height + 1 >= screen.height);
  const css = pick(seed, monitors, (m) => `tela:${m.width}x${m.height}`)?.css ?? screen; // maior que todos: a real
  return {
    threads,
    memory,
    ...(chosen?.touch && { touch: true }),
    screen: { ...css, availWidth: css.width, availHeight: css.height - taskbar, scale },
    // Placa de marca desconhecida: melhor mostrar a verdadeira que uma que ela não consegue imitar.
    gpu: maker && {
      vendor: GENERATION[maker].vendor,
      renderer: `ANGLE (${GENERATION[maker].label}, ${gpu.name} (0x0000${gpu.id}) Direct3D11 vs_5_0 ps_5_0, D3D11)`,
      maker,
      architecture: GENERATION[maker].architecture,
    },
  };
}
