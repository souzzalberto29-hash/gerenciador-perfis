// Parte que só existe na página principal; junta tudo e envia ao servidor.

async function audioHash() {
  const ctx = new OfflineAudioContext(1, 5000, 44100);
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.value = 10000;
  const comp = ctx.createDynamicsCompressor();
  osc.connect(comp).connect(ctx.destination);
  osc.start();
  const data = (await ctx.startRendering()).getChannelData(0);
  return labHash(new Uint8Array(data.buffer.slice(0)));
}

function audioTampered() {
  const buffer = new AudioBuffer({ length: 1000, sampleRate: 44100 });
  const source = new Float32Array(1000).fill(0.25);
  buffer.copyToChannel(source, 0);
  return buffer.getChannelData(0).reduce((n, v) => n + (v !== 0.25 ? 1 : 0), 0);
}

function fonts() {
  const list = ['Segoe UI', 'Calibri', 'Cambria', 'Consolas', 'Tahoma', 'Verdana', 'Georgia', 'Impact',
    'Segoe UI Emoji', 'MS Gothic', 'Bahnschrift', 'Ink Free', 'Segoe Fluent Icons', 'Helvetica Neue',
    'Menlo', 'Ubuntu', 'DejaVu Sans', 'Liberation Sans', 'Roboto'];
  const ctx = document.createElement('canvas').getContext('2d');
  const width = (font) => { ctx.font = `40px ${font}`; return ctx.measureText('mmmMMMwwwlliiWQ@#').width; };
  const bases = ['monospace', 'serif', 'sans-serif'];
  return list.filter((name) => bases.some((base) => width(`"${name}", ${base}`) !== width(base)));
}

/**
 * ClientRects de caixas com posição e tamanho escolhidos aqui. Quartos de pixel são exatos em
 * qualquer zoom comum: todo valor lido diferente é alteração que um site consegue provar.
 */
function rects() {
  const known = [[10, 10, 100, 50], [20.5, 30.25, 200.5, 40.75], [300, 200, 1000, 500]];
  const holder = document.createElement('div');
  holder.style.cssText = 'position:absolute;left:0;top:0;width:3000px;visibility:hidden';
  document.body.append(holder);
  const build = {
    fixed: ([x, y, w, h]) => `position:fixed;left:${x}px;top:${y}px;width:${w}px;height:${h}px`,
    absolute: ([x, y, w, h]) => `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px`,
    // No fluxo normal: a altura negativa embaixo devolve a caixa seguinte ao topo.
    normal: ([x, y, w, h]) => `margin:0 0 ${-(y + h)}px ${x}px;padding-top:${y}px;width:${w}px;height:${h}px`,
  };
  const result = {};
  for (const [position, css] of Object.entries(build)) {
    const boxes = known.map((box) => {
      const el = document.createElement('div');
      el.style.cssText = css(box);
      holder.append(el);
      return el;
    });
    // Na posição normal o espaço de cima faz parte da caixa.
    const expected = position === 'normal' ? known.map(([x, y, w, h]) => [x, 0, w, y + h]) : known;
    const read = (how) => boxes.map(how).map((r) => [r.x, r.y, r.width, r.height]);
    const values = read((el) => el.getBoundingClientRect());
    const list = read((el) => el.getClientRects()[0]);
    const again = read((el) => el.getBoundingClientRect());
    const tampered = (data) => data.flat().filter((v, i) => v !== expected.flat()[i]).length;
    result[position] = {
      values, tampered: tampered(values), tamperedList: tampered(list), stable: JSON.stringify(values) === JSON.stringify(again),
    };
    boxes.forEach((el) => el.remove());
  }
  holder.remove();
  return result;
}

/** A largura do mesmo texto pelo canvas e pela página: num navegador comum, quase iguais. */
function textWidths() {
  const text = 'Perfil ação 123 WiWi';
  const font = '17px Arial';
  const span = document.createElement('span');
  span.style.cssText = `position:absolute;white-space:pre;font:${font}`;
  span.textContent = text;
  document.body.append(span);
  const page = span.getBoundingClientRect().width;
  span.remove();
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = font;
  return { canvas: ctx.measureText(text).width, page };
}

/** A mesma tela por outros caminhos: consultas de CSS e a espessura real de uma borda de 1px. */
function screenElsewhere() {
  const matches = (query) => matchMedia(`(${query})`).matches;
  const box = document.createElement('div');
  box.style.border = '1px solid';
  document.body.append(box);
  const border = parseFloat(getComputedStyle(box).borderTopWidth);
  box.remove();
  return {
    border,
    dpr: devicePixelRatio,
    css: matches(`device-width: ${screen.width}px`) && matches(`device-height: ${screen.height}px`) && matches(`resolution: ${devicePixelRatio}dppx`),
  };
}

/** Getters e funções trocados por JavaScript deixam de se declarar "[native code]". */
function patchedNatives() {
  const text = Function.prototype.toString;
  const targets = {
    'navigator.webdriver': [Navigator.prototype, 'webdriver'],
    'navigator.platform': [Navigator.prototype, 'platform'],
    'navigator.languages': [Navigator.prototype, 'languages'],
    'navigator.userAgent': [Navigator.prototype, 'userAgent'],
    'navigator.hardwareConcurrency': [Navigator.prototype, 'hardwareConcurrency'],
    'screen.width': [Screen.prototype, 'width'],
    'webgl.getParameter': [WebGLRenderingContext.prototype, 'getParameter'],
    'canvas.toDataURL': [HTMLCanvasElement.prototype, 'toDataURL'],
    'canvas.getImageData': [CanvasRenderingContext2D.prototype, 'getImageData'],
    'permissions.query': [Permissions.prototype, 'query'],
  };
  const patched = Object.entries(targets).filter(([, [proto, key]]) => {
    const d = Object.getOwnPropertyDescriptor(proto, key);
    const fn = d?.get ?? d?.value;
    return !fn || !text.call(fn).includes('[native code]');
  }).map(([name]) => name);
  return [...patched, ...Object.getOwnPropertyNames(navigator).map((k) => `navigator.${k} (próprio)`)];
}

async function drm(system) {
  const config = [{
    initDataTypes: ['cenc'],
    videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"', robustness: '' }],
  }];
  try {
    const access = await navigator.requestMediaKeySystemAccess(system, config);
    await access.createMediaKeys();
    return true;
  } catch {
    return false;
  }
}

async function webrtc(port) {
  const candidates = [];
  const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
  pc.onicecandidate = (e) => { if (e.candidate) candidates.push(e.candidate.candidate); };
  pc.createDataChannel('x');
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((resolve) => setTimeout(resolve, 2000));
  pc.close();
  return candidates;
}

function frame(url, name) {
  return new Promise((resolve) => {
    addEventListener('message', (e) => { if (e.data?.lab === name) resolve(e.data.data); });
    const el = document.createElement('iframe');
    el.src = `${url}#${name}`;
    document.body.append(el);
  });
}

function worker() {
  return new Promise((resolve) => {
    const w = new Worker('/worker.js');
    w.onmessage = (e) => resolve(e.data);
    w.onerror = (e) => resolve({ error: e.message });
  });
}

const limit = (promise, ms = 15000) => Promise.race([
  Promise.resolve(promise).catch((e) => ({ error: String(e) })),
  new Promise((resolve) => setTimeout(resolve, ms, { error: 'tempo esgotado' })),
]);

async function voices() {
  if (!speechSynthesis.getVoices().length) {
    await new Promise((resolve) => { speechSynthesis.onvoiceschanged = resolve; setTimeout(resolve, 1500); });
  }
  return speechSynthesis.getVoices().map((v) => v.name);
}

async function main() {
  const info = await (await fetch('/info')).json();
  const other = `http://localhost:${location.port}/frame.html`; // outro site: outro processo
  const [page, sameFrame, crossFrame, dedicated] = await Promise.all([
    limit(collectShared()), limit(frame('/frame.html', 'mesmo')), limit(frame(other, 'outro')), limit(worker()),
  ]);
  const video = document.createElement('video');
  const rect = document.getElementById('caixa').getBoundingClientRect();
  const report = {
    page, sameFrame, crossFrame, worker: dedicated,
    only: {
      screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight, colorDepth: screen.colorDepth },
      window: { outerWidth, outerHeight, innerWidth, innerHeight, screenX, screenY, dpr: Math.round(devicePixelRatio * 1000) / 1000 },
      vendor: navigator.vendor,
      maxTouchPoints: navigator.maxTouchPoints,
      plugins: [...navigator.plugins].map((p) => p.name),
      pdfViewer: navigator.pdfViewerEnabled,
      chromeObject: window.chrome ? Object.keys(window.chrome).sort() : null,
      fonts: fonts(),
      voices: await limit(voices()),
      audio: await limit(audioHash()),
      audioTampered: audioTampered(),
      audioRate: new OfflineAudioContext(1, 5000, 44100).sampleRate,
      rect: [rect.x, rect.y, rect.width, rect.height],
      rects: rects(),
      textWidths: textWidths(),
      screenElsewhere: screenElsewhere(),
      patched: patchedNatives(),
      h264: video.canPlayType('video/mp4; codecs="avc1.42E01E"'),
      widevine: await limit(drm('com.widevine.alpha')),
      notification: Notification.permission,
      permission: (await navigator.permissions.query({ name: 'notifications' })).state,
      webrtc: await limit(webrtc(info.stunPort)),
      extension: document.documentElement.dataset.extensao ?? null,
      cookie: document.cookie,
      stored: localStorage.getItem('lab'),
    },
  };
  // Marca para conferir, na próxima abertura, se o login sobreviveu.
  document.cookie = `lab=${info.id}; max-age=86400; path=/`;
  localStorage.setItem('lab', info.id);
  await fetch('/report', { method: 'POST', body: JSON.stringify(report) });
  document.getElementById('estado').textContent = 'pronto';
  document.title = 'Laboratório pronto';
}

main().catch((error) => fetch('/report', { method: 'POST', body: JSON.stringify({ error: String(error?.stack ?? error) }) }));
