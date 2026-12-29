// Página comandada pelo laboratório: pergunta o que fazer, faz e responde.
// Só usa o que qualquer site consegue usar; não altera nada no navegador.

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const actions = {
  async look() {
    const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions();
    return {
      timezone: timeZone,
      intlLocale: locale,
      language: navigator.language,
      languages: [...navigator.languages],
      webdriver: navigator.webdriver,
      cookie: document.cookie,
      headers: await (await fetch('/headers', { cache: 'no-store' })).json(),
    };
  },

  login(value) {
    document.cookie = `login=${value}; max-age=86400; path=/`;
  },

  /** Lê uma resposta de outro site. O site precisa permitir (CORS). */
  async get(url, ms = 20000) {
    try {
      const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(ms) });
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { error: error.name };
    }
  },

  /** Só tenta chegar ao endereço: a resposta não importa. */
  async touch(urls, ms = 6000) {
    await Promise.allSettled(urls.map((url) => fetch(url, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(ms) })));
  },

  /** Dicas com que um site pede ao navegador que resolva nomes ou conecte antes da hora. */
  async hint(rel, urls, ms = 4000) {
    for (const href of urls) document.head.append(Object.assign(document.createElement('link'), { rel, href }));
    await wait(ms);
  },

  async webrtc(stunUrls, ms = 5000) {
    const candidates = [];
    const pc = new RTCPeerConnection({ iceServers: stunUrls.map((urls) => ({ urls })) });
    pc.onicecandidate = (e) => { if (e.candidate) candidates.push(e.candidate.candidate); };
    pc.createDataChannel('x');
    await pc.setLocalDescription(await pc.createOffer());
    await wait(ms);
    const sdp = pc.localDescription.sdp;
    pc.close();
    return { candidates, sdp };
  },
};

async function main() {
  for (;;) {
    const { id, action, args } = await (await fetch('/next', { cache: 'no-store' })).json();
    if (!action) continue; // nada por enquanto
    let answer;
    try {
      answer = { value: await actions[action](...args) };
    } catch (error) {
      answer = { error: String(error) };
    }
    await fetch('/answer', { method: 'POST', body: JSON.stringify({ id, ...answer }) });
  }
}

main();
