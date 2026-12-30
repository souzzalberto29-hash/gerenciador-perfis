// Roda dentro do navegador medido: na página, nos iframes e no Worker.
// Só lê o que qualquer site consegue ler; não altera nada.

async function labHash(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function labDraw(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#f60';
  ctx.fillRect(100, 1, 62, 20);
  ctx.fillStyle = '#069';
  ctx.font = '15px Arial';
  ctx.fillText('Perfil ação 123 <canvas>', 2, 17);
  ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
  ctx.font = '18px "Segoe UI"';
  ctx.fillText('Perfil ação 123 <canvas>', 4, 45);
  ctx.beginPath();
  ctx.arc(200, 30, 22, 0, Math.PI * 2);
  ctx.fill();
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

/** Grava pixels conhecidos e lê de volta: diferença = ruído que um site consegue provar. */
function labCanvasTampered() {
  const canvas = new OffscreenCanvas(64, 64);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const image = ctx.createImageData(64, 64);
  // Vizinhos sempre bem diferentes: é onde os motores escondem o ruído.
  let state = 12345;
  for (let i = 0; i < image.data.length; i += 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    image.data[i] = i % 4 === 3 ? 255 : (state >>> 16) % 256;
  }
  ctx.putImageData(image, 0, 0);
  const back = ctx.getImageData(0, 0, 64, 64).data;
  let changed = 0;
  for (let i = 0; i < back.length; i += 1) if (back[i] !== image.data[i]) changed += 1;
  return changed;
}

async function labWebgl() {
  const canvas = new OffscreenCanvas(128, 64);
  const gl = canvas.getContext('webgl', { preserveDrawingBuffer: true });
  if (!gl) return null;
  gl.getExtension('WEBGL_debug_renderer_info');
  const shader = (type, source) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER,
    'attribute vec2 p; varying vec2 v; void main(){ v = p; gl_Position = vec4(p, 0.0, 1.0); }'));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER,
    'precision highp float; varying vec2 v; void main(){ gl_FragColor = vec4(sin(v.x*9.0)*.5+.5, cos(v.y*7.0)*.5+.5, fract(v.x*v.y*3.0), 1.0); }'));
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 0, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const pixels = new Uint8Array(128 * 64 * 4);
  gl.readPixels(0, 0, 128, 64, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

  // Cor pura: qualquer valor diferente é adulteração visível.
  gl.clearColor(1, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const solid = new Uint8Array(128 * 64 * 4);
  gl.readPixels(0, 0, 128, 64, gl.RGBA, gl.UNSIGNED_BYTE, solid);
  let changed = 0;
  for (let i = 0; i < solid.length; i += 1) if (solid[i] !== [255, 0, 0, 255][i % 4]) changed += 1;

  return {
    vendor: gl.getParameter(37445),
    renderer: gl.getParameter(37446),
    maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    maxVertexUniforms: gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS),
    extensions: await labHash((gl.getSupportedExtensions() ?? []).join()),
    image: await labHash(pixels),
    tampered: changed,
  };
}

async function labWebgpu() {
  // Pode não responder com a placa ocupada: desiste em vez de travar a medição toda.
  const adapter = await Promise.race([
    navigator.gpu?.requestAdapter().catch(() => null),
    new Promise((resolve) => setTimeout(resolve, 8000, 'sem resposta')),
  ]);
  if (typeof adapter === 'string') return { vendor: adapter };
  if (!adapter) return null;
  const { vendor, architecture, subgroupMinSize, subgroupMaxSize } = adapter.info ?? {};
  return { vendor, architecture, subgroupMinSize, subgroupMaxSize, features: [...adapter.features].sort() };
}

/** O que existe tanto em página quanto em Worker. */
async function collectShared() {
  const start = performance.now();
  const steps = {};
  const mark = (name) => { steps[name] = Math.round(performance.now() - start); };
  const ua = navigator.userAgentData;
  const high = await ua?.getHighEntropyValues([
    'architecture', 'bitness', 'fullVersionList', 'model', 'platformVersion', 'wow64', 'uaFullVersion',
  ]);
  const headers = await (await fetch('/headers', { cache: 'no-store' })).json();
  mark('cabeçalhos');
  const first = labDraw(new OffscreenCanvas(260, 60));
  const canvas = await labHash(first);
  mark('canvas');
  const webgl = await labWebgl();
  mark('webgl');
  const webgpu = await labWebgpu();
  mark('webgpu');
  return {
    steps,
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    language: navigator.language,
    languages: [...navigator.languages],
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: navigator.deviceMemory ?? null,
    webdriver: navigator.webdriver ?? null, // não existe em Worker
    uaData: ua ? { brands: ua.brands, mobile: ua.mobile, platform: ua.platform, ...high } : null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    intlLocale: Intl.DateTimeFormat().resolvedOptions().locale,
    offset: new Date(2026, 0, 15).getTimezoneOffset(),
    dateText: new Date(2026, 0, 15).toString(),
    canvas,
    canvasStable: canvas === await labHash(labDraw(new OffscreenCanvas(260, 60))),
    canvasTampered: labCanvasTampered(),
    webgl,
    webgpu,
    headers,
  };
}
