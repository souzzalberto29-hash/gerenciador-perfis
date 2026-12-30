/**
 * Procura contradições no que um navegador declarou ao laboratório.
 * As regras foram calibradas num Chrome real: nele, todas precisam passar.
 */

const CONTEXTS = { page: 'página', sameFrame: 'iframe', crossFrame: 'iframe de outro site', worker: 'Worker' };
const major = (version) => String(version ?? '').split('.')[0];
const uaMajor = (ua) => /Chrome\/(\d+)/.exec(ua ?? '')?.[1] ?? null;
const realBrand = (brands) => brands?.find((b) => ['Google Chrome', 'Chromium'].includes(b.brand));
const unquote = (value) => value?.replaceAll('"', '');

/** "pt-BR,pt;q=0.9" -> ["pt-BR", "pt"] */
const acceptLanguages = (header) => (header ?? '').split(',').map((item) => item.split(';')[0].trim()).filter(Boolean);

function platformFamily(text) {
  if (/win/i.test(text ?? '')) return 'Windows';
  if (/mac/i.test(text ?? '')) return 'macOS';
  if (/linux/i.test(text ?? '')) return 'Linux';
  return `desconhecido (${text})`;
}

/** Fabricante da placa de vídeo, para cruzar WebGL com WebGPU. */
function gpuMaker(text) {
  for (const maker of ['nvidia', 'intel', 'amd', 'apple', 'qualcomm']) if (new RegExp(maker, 'i').test(text ?? '')) return maker;
  return /radeon/i.test(text ?? '') ? 'amd' : null;
}

/**
 * O que a placa mostra diga o navegador o que disser. Intel (gen-12lp) e NVIDIA foram medidas. Na AMD, 32 é o
 * menor grupo da RDNA segundo a AMD, não medido aqui; a Vega usa 64 e deve reprovar, porque declaramos rdna-2.
 */
const REAL_LIMITS = {
  intel: { subgroups: [8, 16], uniforms: 4096 },
  nvidia: { subgroups: [32, 32], uniforms: 4095 },
  amd: { subgroups: [32], uniforms: 4096 },
};
/** Recursos que o Chrome mostrou na Intel e na NVIDIA. */
const CHROME_WEBGPU = ['shader-f16', 'subgroups'];

/** @returns {{ id: string, ok: boolean, detail: string }[]} */
export function findContradictions(report, { timezone, language } = {}) {
  const results = [];
  const check = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : detail });
  const { page, only, navigation } = report;
  const contexts = Object.entries(CONTEXTS).map(([key, label]) => ({ label, data: report[key] }));

  const broken = contexts.filter((c) => !c.data || c.data.error);
  check('todos os contextos responderam', !broken.length, broken.map((c) => `${c.label}: ${c.data?.error}`).join('; '));
  if (broken.some((c) => c.data === page)) return results; // sem a página não há o que comparar
  const alive = contexts.filter((c) => !broken.includes(c));

  /** O mesmo valor precisa aparecer em página, iframes e Worker. */
  const same = (id, read) => {
    const values = alive.map((c) => [c.label, JSON.stringify(read(c.data))]);
    const reference = values[0]?.[1];
    const different = values.filter(([, v]) => v !== reference);
    check(`${id} igual em todos os contextos`, !different.length, `página=${reference}; ${different.map(([l, v]) => `${l}=${v}`).join('; ')}`);
  };
  same('user-agent', (d) => d.userAgent);
  same('platform', (d) => d.platform);
  same('marcas', (d) => d.uaData);
  same('idiomas', (d) => d.languages);
  same('fuso', (d) => [d.timezone, d.offset]);
  same('Intl', (d) => d.intlLocale);
  same('CPU e memória', (d) => [d.hardwareConcurrency, d.deviceMemory]);
  same('canvas', (d) => d.canvas);
  same('WebGL', (d) => d.webgl);
  same('WebGPU', (d) => d.webgpu);

  check('webdriver desligado', !page.webdriver, `navigator.webdriver=${page.webdriver}`);
  check('sem funções trocadas por JavaScript', !only.patched.length, only.patched.join(', '));

  // Versão e marca
  const brand = realBrand(page.uaData?.brands);
  const full = realBrand(page.uaData?.fullVersionList);
  check('versão do user-agent = versão das marcas', uaMajor(page.userAgent) && uaMajor(page.userAgent) === major(brand?.version),
    `user-agent=${uaMajor(page.userAgent)}, marcas=${brand?.version}`);
  check('versão curta = versão completa', major(full?.version) === major(brand?.version), `${brand?.version} x ${full?.version}`);
  check('marca "Google Chrome" presente', page.uaData?.brands.some((b) => b.brand === 'Google Chrome'),
    (page.uaData?.brands ?? []).map((b) => b.brand).join(', '));

  // Sistema
  const families = [page.userAgent, page.platform, page.uaData?.platform, unquote(navigation['sec-ch-ua-platform'])].map(platformFamily);
  check('sistema igual em user-agent, platform, marcas e cabeçalho', new Set(families).size === 1, families.join(' / '));

  // Cabeçalhos: na navegação e nos pedidos feitos por cada contexto
  const sets = [['navegação', navigation], ...alive.map((c) => [c.label, c.data.headers])];
  const wrongUa = sets.filter(([, h]) => h['user-agent'] !== page.userAgent);
  check('cabeçalho User-Agent = navigator', !wrongUa.length, wrongUa.map(([l, h]) => `${l}: ${h['user-agent']}`).join('; '));
  const brandList = (page.uaData?.brands ?? []).map((b) => `"${b.brand}";v="${b.version}"`).join(', ');
  // Pedidos feitos por Worker saem sem este cabeçalho também no Chrome real.
  const wrongBrands = sets.filter(([label, h]) => h['sec-ch-ua'] !== brandList && !(label === CONTEXTS.worker && !h['sec-ch-ua']));
  check('cabeçalho Sec-CH-UA = marcas', !wrongBrands.length, wrongBrands.map(([l, h]) => `${l}: ${h['sec-ch-ua']}`).join('; '));
  const wrongLang = sets.filter(([, h]) => acceptLanguages(h['accept-language']).join() !== page.languages.join());
  check('cabeçalho Accept-Language = idiomas', !wrongLang.length,
    `navigator=${page.languages}; ${wrongLang.map(([l, h]) => `${l}: ${h['accept-language']}`).join('; ')}`);
  check('Intl combina com o idioma', page.intlLocale.split('-')[0] === page.language.split('-')[0], `${page.intlLocale} x ${page.language}`);
  if (language) check('idioma pedido foi aplicado', page.language === language, `${page.language}, esperado ${language}`);
  if (timezone) check('fuso pedido foi aplicado', page.timezone === timezone, `${page.timezone}, esperado ${timezone}`);

  // Janela e tela
  const { screen, window: w } = only;
  check('janela cabe na tela', w.outerWidth <= screen.width + 16 && w.outerHeight <= screen.height + 16,
    `janela ${w.outerWidth}x${w.outerHeight}, tela ${screen.width}x${screen.height}`);
  check('página menor que a janela', w.innerWidth <= w.outerWidth && w.innerHeight < w.outerHeight,
    `página ${w.innerWidth}x${w.innerHeight}, janela ${w.outerWidth}x${w.outerHeight}`);
  check('área útil menor que a tela', screen.availWidth <= screen.width && screen.availHeight <= screen.height,
    `${screen.availWidth}x${screen.availHeight} em ${screen.width}x${screen.height}`);
  const sizes = [screen.width, screen.height, screen.availWidth, screen.availHeight];
  check('a barra de tarefas ocupa espaço', sizes[1] !== sizes[3] || sizes[0] !== sizes[2], 'tela e área útil idênticas');

  const { border, dpr, css } = only.screenElsewhere;
  check('CSS vê a mesma tela', css, `consultas de CSS não batem com ${screen.width}x${screen.height} em ${dpr}x`);
  // O navegador arredonda bordas para pixels inteiros do monitor: 1px em 125% vira 0,8px.
  check('escala da tela é a verdadeira', Math.abs(border - Math.max(1, Math.floor(dpr)) / dpr) < 0.01, `borda de 1px mede ${border}px em ${dpr}x`);

  // Placa de vídeo
  const renderer = page.webgl?.renderer ?? '';
  check('placa de vídeo real', page.webgl && !/swiftshader|basic render|llvmpipe/i.test(renderer), renderer || 'sem WebGL');
  if (platformFamily(page.platform) === 'Windows') {
    check('placa de vídeo com formato do Windows', /^ANGLE \(.*(Direct3D|D3D)/.test(renderer), renderer);
    check('fontes do Windows presentes', ['Segoe UI', 'Calibri', 'Consolas', 'Tahoma'].every((f) => only.fonts.includes(f)), only.fonts.join(', '));
    const foreign = only.fonts.filter((f) => ['Helvetica Neue', 'Menlo', 'Ubuntu', 'DejaVu Sans'].includes(f));
    check('sem fontes de outro sistema', !foreign.length, foreign.join(', '));
  }
  const makers = [gpuMaker(renderer), gpuMaker(page.webgpu?.vendor)];
  check('WebGL e WebGPU citam o mesmo fabricante', !makers[0] || !makers[1] || makers[0] === makers[1], makers.join(' x '));

  const limits = REAL_LIMITS[makers[0]];
  const { subgroupMinSize: min, subgroupMaxSize: max, features } = page.webgpu ?? {};
  if (limits && page.webgl.maxVertexUniforms) {
    check('limites do WebGL são os da marca declarada', page.webgl.maxVertexUniforms === limits.uniforms,
      `${makers[0]} com ${page.webgl.maxVertexUniforms} vetores, esperado ${limits.uniforms}`);
  }
  if (limits && min) {
    check('subgrupos do WebGPU são os da marca declarada', limits.subgroups.every((size, i) => [min, max][i] === size),
      `${makers[0]} com ${min}/${max}, esperado ${limits.subgroups.join('/')}`);
  }
  if (features) {
    const missing = CHROME_WEBGPU.filter((name) => !features.includes(name));
    check('recursos do WebGPU como no Chrome', !missing.length, `faltam ${missing.join(', ')}`);
  }

  const architecture = page.webgpu?.architecture;
  check('geração da placa escrita como no Chrome', !architecture || /^[a-z]+(-\d+[a-z]*)?$/.test(architecture), architecture);

  // Ruído que um site consegue provar
  check('canvas devolve os pixels gravados', page.canvasTampered === 0, `${page.canvasTampered} valores alterados`);
  check('canvas igual em duas leituras', page.canvasStable, 'mudou entre leituras');
  check('WebGL devolve a cor pura', !page.webgl?.tampered, `${page.webgl?.tampered} valores alterados`);
  check('áudio devolve as amostras gravadas', only.audioTampered === 0, `${only.audioTampered} amostras alteradas`);
  check('áudio usa a taxa pedida', only.audioRate === 44100, `pediu 44100, recebeu ${only.audioRate}`);
  check('medidas de elementos exatas', only.rect.join() === '10,10,100,50', only.rect.join());
  const moved = Object.entries(only.rects).filter(([, r]) => r.tampered || r.tamperedList || !r.stable);
  check('medidas exatas em qualquer posição', !moved.length, moved.map(([position, r]) => `${position}: ${r.tampered} de 12 valores alterados`).join('; '));
  const { canvas: canvasWidth, page: pageWidth } = only.textWidths;
  check('texto tem a mesma largura no canvas e na página', Math.abs(canvasWidth - pageWidth) < 1, `canvas ${canvasWidth}, página ${pageWidth}`);

  // O que um Google Chrome de verdade sempre tem
  check('objeto window.chrome completo', ['app', 'csi', 'loadTimes'].every((k) => only.chromeObject?.includes(k)), JSON.stringify(only.chromeObject));
  check('vídeo H.264', only.h264 === 'probably', `"${only.h264}"`);
  check('DRM Widevine', only.widevine === true, 'indisponível');
  check('vozes do Google', only.voices.some?.((v) => v.startsWith('Google ')), `${only.voices.length} vozes, nenhuma do Google`);
  check('notificações coerentes', (only.notification === 'default' ? 'prompt' : only.notification) === only.permission,
    `${only.notification} x ${only.permission}`);
  return results;
}

/** Traços que distinguem (ou ligam) dois perfis. */
export function traits(report) {
  const { page, only } = report;
  return {
    canvas: page.canvas,
    webglImagem: page.webgl?.image,
    placa: page.webgl?.renderer,
    audio: only.audio,
    fontes: only.fonts.join(),
    cpuMemoria: `${page.hardwareConcurrency}/${page.deviceMemory}`,
  };
}
