import path from 'node:path';
import Database from 'better-sqlite3';

/** Muda o banco por fora, para simular o que a API não deixa: perfil no automático e teste antigo. */
export function editDatabase(dir, change) {
  const db = new Database(path.join(dir, 'profiles.db'));
  try {
    return change(db);
  } finally {
    db.close();
  }
}

/** null = automático. Grava direto porque fingerprint.js ainda pode trocar null pelo padrão dele. */
export function setRegion(dir, profileId, { timezoneId = null, locale = null } = {}) {
  editDatabase(dir, (db) => db.prepare(`
    UPDATE profiles SET fingerprint_config = json_set(fingerprint_config, '$.timezoneId', ?, '$.locale', ?) WHERE id = ?
  `).run(timezoneId, locale, profileId));
}

export const GERMANY = { ip: '203.0.113.9', country_code: 'DE', timezone: { id: 'Europe/Berlin' } };
export const FRANCE = { ip: '203.0.113.8', country_code: 'FR', timezone: { id: 'Europe/Paris' } };
