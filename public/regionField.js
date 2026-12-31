import { askIdentity } from './identityDialog.js';
import { api } from './ui.js';

const AUTOMATIC = 'Automático pelo proxy';

/** Idiomas oferecidos na tela. Inclui todos os que o automático pode escolher. */
export const LOCALES = [
  'ar-AE', 'ar-EG', 'ar-MA', 'ar-SA', 'bg-BG', 'cs-CZ', 'da-DK', 'de-AT', 'de-CH', 'de-DE', 'el-CY', 'el-GR', 'en-AU', 'en-CA',
  'en-GB', 'en-GH', 'en-IE', 'en-IN', 'en-KE', 'en-MT', 'en-NG', 'en-NZ', 'en-PH', 'en-SG', 'en-US', 'en-ZA', 'es-AR', 'es-BO',
  'es-CL', 'es-CO', 'es-CR', 'es-DO', 'es-EC', 'es-ES', 'es-GT', 'es-HN', 'es-MX', 'es-NI', 'es-PA', 'es-PE', 'es-PR', 'es-PY',
  'es-SV', 'es-UY', 'es-VE', 'et-EE', 'fi-FI', 'fr-BE', 'fr-CA', 'fr-CH', 'fr-FR', 'fr-LU', 'he-IL', 'hr-HR', 'hu-HU', 'id-ID',
  'it-CH', 'it-IT', 'ja-JP', 'ko-KR', 'lt-LT', 'lv-LV', 'ms-MY', 'nb-NO', 'nl-BE', 'nl-NL', 'pl-PL', 'pt-AO', 'pt-BR', 'pt-MZ',
  'pt-PT', 'ro-RO', 'ru-RU', 'sk-SK', 'sl-SI', 'sr-RS', 'sv-SE', 'th-TH', 'tr-TR', 'uk-UA', 'vi-VN', 'zh-CN', 'zh-HK', 'zh-TW',
];

const languageNames = new Intl.DisplayNames('pt-BR', { type: 'language' });

/** O valor salvo pode ser antigo e inválido: aí aparece como está. */
function localeLabel(value) {
  try {
    return `${languageNames.of(value)} (${value})`;
  } catch {
    return value;
  }
}

function fillSelect(select, values, current, label = (value) => value) {
  // Um valor salvo fora da lista continua aparecendo: salvar outro campo não pode trocá-lo.
  const all = current && !values.includes(current) ? [current, ...values] : values;
  const options = all.map((value) => new Option(label(value), value));
  select.replaceChildren(new Option(AUTOMATIC, ''), ...options);
  select.value = current ?? '';
  select.dataset.saved = select.value;
}

/** Preenche "Fuso" e "Idioma" com o que está salvo. Sem valor = automático. */
export function fillRegion(form, config) {
  const { timezoneId, locale } = form.elements;
  fillSelect(timezoneId, Intl.supportedValuesOf('timeZone'), config?.timezoneId);
  fillSelect(locale, LOCALES, config?.locale, localeLabel);
}

/** Só o que mudou, no formato da API. Nada mudou: objeto vazio. */
export function readRegion(form) {
  const { timezoneId, locale } = form.elements;
  const changed = [timezoneId, locale].filter((select) => select.value !== select.dataset.saved);
  if (!changed.length) return {};
  return { fingerprint_config: Object.fromEntries(changed.map((select) => [select.name, select.value || null])) };
}

/**
 * Abre o perfil. Se o navegador dele não foi baixado, `askDownload(perfil, erro)` oferece baixar.
 * Se o PC não combina com a identidade guardada, ou se o país do proxy mudou, pergunta antes.
 * Se outro perfil sai pelo mesmo IP, `askShared(perfil, erro)` responde se abre mesmo assim.
 * Desistir deixa o perfil fechado. `answers` são as respostas que a pessoa já deu.
 */
export async function openProfile(profile, { askDownload, askShared }, answers = {}) {
  const { id, name } = profile;
  try {
    await api('POST', `/profiles/${id}/open`, { identity: 'ask', shared_ip: 'ask', ...answers });
  } catch (error) {
    if (error.code === 'ENGINE_NOT_INSTALLED') {
      if (!(await askDownload(profile, error))) return;
      return openProfile(profile, { askDownload: (_, again) => { throw again; }, askShared }, answers); // sumiu logo depois de baixar: mostra o erro
    }
    if (error.code === 'IDENTITY_CHANGED') {
      const identity = await askIdentity(name, error.message);
      return identity && openProfile(profile, { askDownload, askShared }, { ...answers, identity });
    }
    if (['IP_SHARED', 'IP_SHARED_BLOCKED'].includes(error.code)) {
      if (!(await askShared(profile, error))) return;
      return openProfile(profile, { askDownload, askShared }, { ...answers, shared_ip: 'accept' });
    }
    if (error.code !== 'COUNTRY_CHANGED') throw error;
    if (!confirm(`${name}: ${error.message} O fuso e o idioma vão mudar junto. Abrir mesmo assim?`)) return;
    return openProfile(profile, { askDownload, askShared }, { ...answers, force: true });
  }
}
