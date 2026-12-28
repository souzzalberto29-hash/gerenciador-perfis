import { ValidationError } from '../utils/errors.js';

/**
 * Fingerprint avançado
 * Mantém compatibilidade com a versão básica e adiciona mais campos.
 */

export const DEFAULT_FINGERPRINT = Object.freeze({
  userAgent: null, // null = usa o do Chromium real
  viewport: Object.freeze({ width: 1366, height: 768 }), // null = acompanha a janela
  locale: null, // null = usa o idioma da configuração (DEFAULT_LANGUAGE)
  timezoneId: 'America/Sao_Paulo',
  platform: 'Win32',
  vendor: 'Google Inc.',
  webglVendor: 'Google Inc. (NVIDIA)',
  webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0)',
  deviceScaleFactor: 1,
  isMobile: false,
  hasTouch: false,
  colorScheme: 'light',
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isDimension = (v) => Number.isInteger(v) && v >= 100 && v <= 10000;

/** Aplica as mudanças sobre uma base e devolve um fingerprint completo e validado. */
export function buildFingerprint(changes = {}, base = DEFAULT_FINGERPRINT) {
  if (!isPlainObject(changes)) {
    throw new ValidationError('fingerprint_config deve ser um objeto');
  }

  const allowedKeys = Object.keys(DEFAULT_FINGERPRINT);
  const unknown = Object.keys(changes).filter((key) => !allowedKeys.includes(key));
  if (unknown.length) {
    throw new ValidationError(`fingerprint_config: campo desconhecido: ${unknown.join(', ')}`);
  }

  const merged = { ...base, ...changes };

  // Validações
  if (merged.userAgent !== null && (typeof merged.userAgent !== 'string' || !merged.userAgent.trim())) {
    throw new ValidationError('fingerprint_config.userAgent deve ser texto ou null');
  }

  if (merged.viewport !== null && !(isDimension(merged.viewport?.width) && isDimension(merged.viewport?.height))) {
    throw new ValidationError('fingerprint_config.viewport deve ser null ou { width, height } entre 100 e 10000');
  }

  return {
    userAgent: merged.userAgent,
    viewport: merged.viewport ? { width: merged.viewport.width, height: merged.viewport.height } : null,
    locale: merged.locale || null,
    timezoneId: merged.timezoneId || 'America/Sao_Paulo',
    platform: merged.platform || 'Win32',
    vendor: merged.vendor || 'Google Inc.',
    webglVendor: merged.webglVendor || 'Google Inc. (NVIDIA)',
    webglRenderer: merged.webglRenderer || 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0)',
    deviceScaleFactor: merged.deviceScaleFactor ?? 1,
    isMobile: Boolean(merged.isMobile),
    hasTouch: Boolean(merged.hasTouch),
    colorScheme: merged.colorScheme || 'light',
  };
}

/** Traduz o fingerprint salvo para as opções de contexto do Playwright. */
export function toContextOptions(fp) {
  const options = {
    timezoneId: fp.timezoneId,
    hasTouch: fp.hasTouch,
    colorScheme: fp.colorScheme,
  };

  if (fp.userAgent) options.userAgent = fp.userAgent;
  if (fp.locale) options.locale = fp.locale;

  options.viewport = fp.viewport;
  if (fp.viewport) {
    // O Playwright só aceita estes dois junto com um viewport fixo.
    options.deviceScaleFactor = fp.deviceScaleFactor;
    options.isMobile = fp.isMobile;
  }

  return options;
}

/**
 * Script que será injetado em todas as páginas para reforçar o fingerprint
 * e remover sinais de automação.
 */
export function getInitScript(fp) {
  return `
    // Remove webdriver
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });

    // Platform
    Object.defineProperty(navigator, 'platform', { get: () => '${fp.platform}' });

    // Languages
    ${fp.locale ? `
    Object.defineProperty(navigator, 'languages', { get: () => ['${fp.locale}', 'en-US', 'en'] });
    Object.defineProperty(navigator, 'language', { get: () => '${fp.locale}' });` : ''}

    // Vendor
    Object.defineProperty(navigator, 'vendor', { get: () => '${fp.vendor}' });

    // Chrome fake
    window.chrome = { runtime: {} };

    // WebGL spoof
    const getParameter = WebGLRenderingContext.prototype.getParameter;
    WebGLRenderingContext.prototype.getParameter = function(parameter) {
      if (parameter === 37445) return '${fp.webglVendor}';
      if (parameter === 37446) return '${fp.webglRenderer}';
      return getParameter.call(this, parameter);
    };

    // Permissions
    const originalQuery = window.navigator.permissions.query;
    window.navigator.permissions.query = (parameters) => (
      parameters.name === 'notifications'
        ? Promise.resolve({ state: Notification.permission })
        : originalQuery(parameters)
    );
  `;
}

/**
 * Gera um fingerprint aleatório coerente (útil na criação de novos perfis)
 */
export function generateRandomFingerprint() {
  const platforms = [
    {
      platform: 'Win32',
      userAgents: [
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      ],
      webglVendor: 'Google Inc. (NVIDIA)',
      webglRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0)',
    },
    {
      platform: 'MacIntel',
      userAgents: [
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ],
      webglVendor: 'Google Inc. (Apple)',
      webglRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)',
    },
  ];

  const chosen = platforms[Math.floor(Math.random() * platforms.length)];
  const viewports = [
    { width: 1920, height: 1080 },
    { width: 1366, height: 768 },
    { width: 1536, height: 864 },
    { width: 1440, height: 900 },
  ];

  const timezones = ['America/Sao_Paulo', 'America/New_York', 'America/Los_Angeles', 'Europe/London'];

  return buildFingerprint({
    userAgent: chosen.userAgents[Math.floor(Math.random() * chosen.userAgents.length)],
    viewport: viewports[Math.floor(Math.random() * viewports.length)],
    platform: chosen.platform,
    webglVendor: chosen.webglVendor,
    webglRenderer: chosen.webglRenderer,
    timezoneId: timezones[Math.floor(Math.random() * timezones.length)],
    locale: 'pt-BR',
  });
}