import { parseField } from '../../core/fingerprint.js';

/** Eram o padrão até aqui: quem tem estes valores não os escolheu. */
const OLD_DEFAULTS = { locale: null, timezoneId: 'America/Sao_Paulo', viewport: { width: 1366, height: 768 }, colorScheme: 'light' };

function clean(field, value) {
  try {
    const parsed = parseField(field, value ?? null);
    return JSON.stringify(parsed) === JSON.stringify(OLD_DEFAULTS[field]) ? null : parsed;
  } catch {
    return null; // inválido
  }
}

/** Deixa em cada perfil só idioma, fuso, tela e tema. null = automático. Inclui os da lixeira. */
export function up(db) {
  const update = db.prepare('UPDATE profiles SET fingerprint_config = ? WHERE id = ?');
  for (const { id, fingerprint_config: json } of db.prepare('SELECT id, fingerprint_config FROM profiles').all()) {
    const old = JSON.parse(json);
    const fields = Object.keys(OLD_DEFAULTS).map((field) => [field, clean(field, old?.[field])]);
    update.run(JSON.stringify(Object.fromEntries(fields)), id);
  }
}
