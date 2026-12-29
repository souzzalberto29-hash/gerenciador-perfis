import { ValidationError } from '../utils/errors.js';

/**
 * O que um perfil pode ajustar no navegador. null = automático, ou o valor real do navegador.
 * Nada aqui disfarça o navegador por JavaScript: esse tipo de disfarce se contradiz e é fácil de notar.
 */
export const DEFAULT_FINGERPRINT = Object.freeze({
  locale: null, // null = idioma da configuração (DEFAULT_LANGUAGE)
  timezoneId: null, // null = automático; sem ninguém que o preencha, o desta máquina
  viewport: null, // null = a página acompanha a janela
  colorScheme: null, // null = tema do sistema
});

/** Existiram até a migração 007. Só servem para explicar o erro e para ler exportações antigas. */
const REMOVED_FIELDS = [
  'userAgent', 'platform', 'vendor', 'webglVendor', 'webglRenderer', 'deviceScaleFactor', 'isMobile', 'hasTouch',
];

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isDimension = (v) => Number.isInteger(v) && v >= 100 && v <= 10000;

function parseLocale(value) {
  try {
    // Devolve vazio para idioma bem escrito que não existe, como "abc".
    const [locale] = typeof value === 'string' ? Intl.DateTimeFormat.supportedLocalesOf(value) : [];
    if (locale) return locale;
  } catch { /* mal escrito, como "pt_BR" */ }
  throw new ValidationError('fingerprint_config.locale deve ser null ou um idioma que existe, como pt-BR');
}

function parseTimezone(value) {
  try {
    // O Intl aceita "+03:00", mas o navegador não abre com isso.
    if (typeof value === 'string' && !/^[+-]/.test(value)) {
      const real = new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
      // O navegador exige as maiúsculas certas. Apelidos, como Asia/Kolkata, ficam como vieram.
      const wrongCase = value === value.toLowerCase() || value.toLowerCase() === real.toLowerCase();
      return wrongCase ? real : value;
    }
  } catch { /* não existe */ }
  throw new ValidationError('fingerprint_config.timezoneId deve ser null ou um fuso que existe, como America/Sao_Paulo');
}

function parseViewport(value) {
  if (isDimension(value?.width) && isDimension(value?.height)) return { width: value.width, height: value.height };
  throw new ValidationError('fingerprint_config.viewport deve ser null ou { width, height } entre 100 e 10000');
}

function parseColorScheme(value) {
  if (value === 'light' || value === 'dark') return value;
  throw new ValidationError('fingerprint_config.colorScheme deve ser null, light ou dark');
}

const PARSERS = { locale: parseLocale, timezoneId: parseTimezone, viewport: parseViewport, colorScheme: parseColorScheme };

/** Valida um campo e devolve o valor na forma certa. Lança ValidationError se não valer. */
export const parseField = (field, value) => (value === null ? null : PARSERS[field](value));

/** Aplica as mudanças sobre uma base e devolve um fingerprint completo e validado. */
export function buildFingerprint(changes = {}, base = DEFAULT_FINGERPRINT) {
  if (!isPlainObject(changes)) {
    throw new ValidationError('fingerprint_config deve ser um objeto');
  }

  const unknown = Object.keys(changes).filter((key) => !Object.hasOwn(DEFAULT_FINGERPRINT, key));
  const removed = unknown.filter((key) => REMOVED_FIELDS.includes(key));
  if (removed.length) {
    throw new ValidationError(`fingerprint_config: campo que não existe mais: ${removed.join(', ')}`);
  }
  if (unknown.length) {
    throw new ValidationError(`fingerprint_config: campo desconhecido: ${unknown.join(', ')}`);
  }

  const merged = { ...DEFAULT_FINGERPRINT, ...base, ...changes };
  return Object.fromEntries(Object.keys(DEFAULT_FINGERPRINT).map((field) => [field, parseField(field, merged[field])]));
}

/** Tira de uma exportação antiga os campos que não existem mais. O resto segue para a validação. */
export function withoutRemovedFields(fingerprint) {
  if (!isPlainObject(fingerprint)) return fingerprint;
  return Object.fromEntries(Object.entries(fingerprint).filter(([key]) => !REMOVED_FIELDS.includes(key)));
}

/** Traduz o fingerprint salvo para as opções de contexto do Playwright. */
export function toContextOptions({ locale, timezoneId, viewport, colorScheme }) {
  return {
    ...(locale && { locale }),
    ...(timezoneId && { timezoneId }),
    // Nestes dois, omitir não é "automático": o Playwright fixaria 1280x720 e o tema claro.
    viewport,
    colorScheme,
  };
}
