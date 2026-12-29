import { ValidationError } from '../utils/errors.js';

/**
 * Idioma mais provável de quem navega em cada país. País fora daqui: en-US.
 *
 * Países de vários idiomas usam o da maior parte da população:
 *   CH Suíça     de-CH  alemão (cerca de 60%), antes de francês e italiano
 *   BE Bélgica   nl-BE  holandês (cerca de 60%), antes de francês
 *   CA Canadá    en-CA  inglês (cerca de 75%); em Quebec, escolha fr-CA à mão
 *   LU Luxemburgo fr-LU  francês, o mais usado em sites e no comércio
 *   IN, SG, ZA, PH, NG, KE, GH  inglês, a língua comum na internet desses países
 */
export const LOCALE_BY_COUNTRY = Object.freeze({
  // Américas
  AR: 'es-AR', BO: 'es-BO', BR: 'pt-BR', CA: 'en-CA', CL: 'es-CL', CO: 'es-CO', CR: 'es-CR', DO: 'es-DO', EC: 'es-EC',
  GT: 'es-GT', HN: 'es-HN', MX: 'es-MX', NI: 'es-NI', PA: 'es-PA', PE: 'es-PE', PR: 'es-PR', PY: 'es-PY', SV: 'es-SV',
  US: 'en-US', UY: 'es-UY', VE: 'es-VE',
  // Europa
  AT: 'de-AT', BE: 'nl-BE', BG: 'bg-BG', CH: 'de-CH', CY: 'el-CY', CZ: 'cs-CZ', DE: 'de-DE', DK: 'da-DK', EE: 'et-EE',
  ES: 'es-ES', FI: 'fi-FI', FR: 'fr-FR', GB: 'en-GB', GR: 'el-GR', HR: 'hr-HR', HU: 'hu-HU', IE: 'en-IE', IT: 'it-IT',
  LT: 'lt-LT', LU: 'fr-LU', LV: 'lv-LV', MT: 'en-MT', NL: 'nl-NL', NO: 'nb-NO', PL: 'pl-PL', PT: 'pt-PT', RO: 'ro-RO',
  RS: 'sr-RS', RU: 'ru-RU', SE: 'sv-SE', SI: 'sl-SI', SK: 'sk-SK', TR: 'tr-TR', UA: 'uk-UA',
  // Ásia e Oceania
  AE: 'ar-AE', AU: 'en-AU', CN: 'zh-CN', HK: 'zh-HK', ID: 'id-ID', IL: 'he-IL', IN: 'en-IN', JP: 'ja-JP', KR: 'ko-KR',
  MY: 'ms-MY', NZ: 'en-NZ', PH: 'en-PH', SA: 'ar-SA', SG: 'en-SG', TH: 'th-TH', TW: 'zh-TW', VN: 'vi-VN',
  // África
  AO: 'pt-AO', EG: 'ar-EG', GH: 'en-GH', KE: 'en-KE', MA: 'ar-MA', MZ: 'pt-MZ', NG: 'en-NG', ZA: 'en-ZA',
});

export const FALLBACK_LOCALE = 'en-US';

export const localeForCountry = (country) => (
  Object.hasOwn(LOCALE_BY_COUNTRY, country ?? '') ? LOCALE_BY_COUNTRY[country] : FALLBACK_LOCALE
);

/** Nome do fuso como o navegador escreve, ou null se não existir. "+03:00" não serve: não é um lugar. */
export function normalizeTimezone(value) {
  if (typeof value !== 'string' || !/^[a-z]/i.test(value)) return null;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** "pt-br" -> "pt-BR", ou null se o idioma não existir. */
export function normalizeLocale(value) {
  if (typeof value !== 'string') return null;
  try {
    return Intl.DateTimeFormat.supportedLocalesOf(value)[0] ?? null;
  } catch {
    return null;
  }
}

const isAutomatic = (value) => value === null || value === undefined;

/** O perfil depende do proxy para saber o fuso ou o idioma? */
export const needsProxyRegion = ({ proxy_id: proxyId, fingerprint_config: { timezoneId, locale } }) => (
  Boolean(proxyId) && (isAutomatic(timezoneId) || isAutomatic(locale))
);

/** Recusa fuso ou idioma escolhido à mão que não exista. Ausente e null são o automático. */
export function assertRegion(config) {
  const { timezoneId, locale } = config ?? {};
  if (!isAutomatic(timezoneId) && !normalizeTimezone(timezoneId)) {
    throw new ValidationError('Fuso inválido: use um nome como Europe/Berlin, ou null para o automático');
  }
  if (!isAutomatic(locale) && !normalizeLocale(locale)) {
    throw new ValidationError('Idioma inválido: use um código como de-DE, ou null para o automático');
  }
}

/**
 * Devolve uma cópia do perfil com fuso e idioma decididos, pronta para abrir.
 * O que foi escolhido à mão vence. No automático, vale o último teste com sucesso do
 * proxy; sem proxy, valem o fuso real do PC (campo ausente) e o idioma da configuração.
 *
 * @param {object} profile como o ProfileManager devolve
 * @param {{ proxy?: { last_country: string|null, last_timezone: string|null }|null, language?: string }} options
 */
export function resolveRegion(profile, { proxy = null, language } = {}) {
  assertRegion(profile.fingerprint_config);
  const { timezoneId, locale, ...rest } = profile.fingerprint_config;
  if (profile.proxy_id && !proxy) throw new Error('Perfil com proxy precisa dos dados do proxy');

  const config = { ...rest };
  if (!isAutomatic(timezoneId)) config.timezoneId = normalizeTimezone(timezoneId);
  else if (proxy) {
    config.timezoneId = normalizeTimezone(proxy.last_timezone);
    // Seguir com o fuso do PC entregaria o que o proxy esconde.
    if (!config.timezoneId) {
      throw new ValidationError('O serviço de consulta não informou o fuso deste proxy. Escolha o fuso à mão no perfil.');
    }
  }
  if (!isAutomatic(locale)) config.locale = normalizeLocale(locale);
  else config.locale = proxy ? localeForCountry(proxy.last_country) : language;
  return { ...profile, fingerprint_config: config };
}
