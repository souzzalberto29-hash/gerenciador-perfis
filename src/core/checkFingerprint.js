import dgram from 'node:dgram';
import { once } from 'node:events';

/** Lê, de dentro de uma página, o que um site enxergaria. */
function readPage() {
  return {
    locale: navigator.language,
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    viewport: `${innerWidth}x${innerHeight}`,
    screen: { width: screen.width, height: screen.height },
    window: { width: outerWidth, height: outerHeight },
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

const size = ({ width, height }) => `${width}x${height}`;
/** O mesmo fuso pode ter dois nomes (Asia/Kolkata e Asia/Calcutta): vale o que o navegador mostra. */
const timezoneName = (timeZone) => new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;

/**
 * Compara o que o perfil pede com o que a página vê.
 *
 * Passe em `fingerprint` os valores usados na abertura. Idioma ou fuso null num perfil com
 * proxy não tem valor certo aqui: aparece com `note`, sem ser comparado.
 *
 * @returns {Promise<{ field: string, expected: unknown, actual: unknown, ok: boolean, known?: boolean, note?: string }[]>}
 *   known = falha que já conhecemos e não tem conserto neste motor
 */
export async function checkFingerprint(context, { fingerprint, language, hasProxy }) {
  const page = await context.newPage();
  try {
    const actual = await page.evaluate(readPage);
    const results = [];
    const compare = (field, expected, value) => results.push({ field, expected, actual: value, ok: value === expected });
    const inform = (field, value, note) => results.push({ field, expected: null, actual: value, ok: true, note });

    const locale = fingerprint.locale ?? (hasProxy ? null : language);
    if (locale) compare('locale', locale, actual.locale);
    else inform('locale', actual.locale, 'automático, não comparado');

    if (fingerprint.timezoneId || !hasProxy) {
      compare('timezoneId', timezoneName(fingerprint.timezoneId ?? undefined), actual.timezoneId);
    } else inform('timezoneId', actual.timezoneId, 'automático, não comparado');

    if (fingerprint.viewport) compare('viewport', size(fingerprint.viewport), actual.viewport);
    else inform('viewport', actual.viewport, 'acompanha a janela');

    results.push({
      field: 'janela cabe na tela',
      expected: `até ${size(actual.screen)}`,
      actual: size(actual.window),
      ok: actual.window.width <= actual.screen.width && actual.window.height <= actual.screen.height,
    });

    results.push({
      field: 'webdriver',
      expected: false,
      actual: actual.webdriver,
      ok: !actual.webdriver,
      ...(actual.webdriver && { known: true, note: 'os sites conseguem ver que há automação' }),
    });

    if (hasProxy) compare('WebRTC fora do proxy', false, await webRtcBypassesProxy(page));
    return results;
  } finally {
    await page.close();
  }
}
