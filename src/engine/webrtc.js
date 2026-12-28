/**
 * Sem isto, uma chamada WebRTC sai direto pela internet e revela o IP real.
 * A mesma trava tem nomes diferentes no Chromium com janela e no sem janela.
 */
export const WEBRTC_ONLY_VIA_PROXY = [
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
];

/** O fingerprint-chromium trava o WebRTC sempre; sem proxy isso só quebraria chamadas de vídeo. */
export const WEBRTC_NORMAL = [
  '--webrtc-ip-handling-policy=default',
  '--force-webrtc-ip-handling-policy=default',
];
