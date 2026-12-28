import dgram from 'node:dgram';
import { once } from 'node:events';

/** Lê, de dentro de uma página, o que um site enxergaria. */
function readPage() {
  const gl = document.createElement('canvas').getContext('webgl');
  gl?.getExtension('WEBGL_debug_renderer_info'); // libera a leitura da placa de vídeo
  return {
    userAgent: navigator.userAgent,
    viewport: `${innerWidth}x${innerHeight}`,
    locale: navigator.language,
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    platform: navigator.platform,
    vendor: navigator.vendor,
    webglVendor: gl?.getParameter(37445) ?? null,
    webglRenderer: gl?.getParameter(37446) ?? null,
    deviceScaleFactor: Math.round(devicePixelRatio * 1000) / 1000, // o navegador devolve 1.00000001
    hasTouch: navigator.maxTouchPoints > 0,
    colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    webdriver: Boolean(navigator.webdriver),
  };
}

/** Tempo para um pacote WebRTC aparecer. Curto demais, um PC lento pareceria seguro. */
const WEBRTC_WAIT_MS = 8000;

/** Roda na página: tenta descobrir o IP por WebRTC, como um site faria. */
async function startWebRtc(stunPort) {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${stunPort}` }] });
  pc.createDataChannel('x');
  await pc.setLocalDescription(await pc.createOffer());
  return pc;
}

/**
 * Diz se o WebRTC consegue mandar pacotes por fora do proxy. O destino é um
 * servidor nesta máquina: nada sai para a internet.
 */
export async function webRtcBypassesProxy(page) {
  const socket = dgram.createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  try {
    const packet = once(socket, 'message', { signal: AbortSignal.timeout(WEBRTC_WAIT_MS) })
      .then(() => true, () => false);
    const connection = await page.evaluateHandle(startWebRtc, socket.address().port);
    const leaked = await packet; // responde assim que o primeiro pacote chega
    await connection.evaluate((pc) => pc.close());
    return leaked;
  } finally {
    socket.close();
  }
}

/**
 * Compara o fingerprint salvo com o que a página vê.
 * @returns {Promise<{ field: string, expected: unknown, actual: unknown, ok: boolean }[]>}
 */
export async function checkFingerprint(context, { fingerprint, language, hasProxy }) {
  const page = await context.newPage();
  try {
    const actual = await page.evaluate(readPage);
    const { userAgent, viewport, locale, isMobile, ...simple } = fingerprint;
    const expected = { ...simple, locale: locale ?? language, webdriver: false };
    // null = "usar o real": não há valor certo para comparar.
    if (userAgent) expected.userAgent = userAgent;
    if (viewport) expected.viewport = `${viewport.width}x${viewport.height}`;
    else delete expected.deviceScaleFactor; // sem viewport fixo, vale a escala da tela

    const results = Object.entries(expected)
      .filter(([, value]) => value !== undefined)
      .map(([field, value]) => ({ field, expected: value, actual: actual[field], ok: actual[field] === value }));

    if (hasProxy) {
      const leaks = await webRtcBypassesProxy(page);
      results.push({ field: 'WebRTC fora do proxy', expected: false, actual: leaks, ok: !leaks });
    }
    return results;
  } finally {
    await page.close();
  }
}
