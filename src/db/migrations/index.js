import fs from 'node:fs';
import * as proxies from './002-proxies.js';
import * as profileList from './003-profile-list.js';
import * as trash from './004-trash.js';
import * as engine from './005-engine.js';
import * as proxyCountry from './006-proxy-country.js';
import * as fingerprintCleanup from './007-fingerprint-cleanup.js';
import * as seed from './008-seed.js';
import * as sealSecrets from './009-seal-secrets.js';
import * as clearcote from './010-clearcote.js';
import * as hardwareIdentity from './011-hardware-identity.js';
import * as purchases from './012-purchases.js';
import * as latePurchases from './013-late-purchases.js';
import * as identitySlot from './014-identity-slot.js';

/**
 * Em ordem: a posição (a partir de 1) é o PRAGMA user_version que a migração deixa.
 * Uma migração publicada nunca muda: para alterar o banco, acrescente outra no fim.
 */
export const MIGRATIONS = [
  // Bancos anteriores às migrações estão na versão 0 e já têm esta tabela (por isso o IF NOT EXISTS).
  (db) => db.exec(fs.readFileSync(new URL('./001-profiles.sql', import.meta.url), 'utf8')),
  proxies.up,
  profileList.up,
  trash.up,
  engine.up,
  proxyCountry.up,
  fingerprintCleanup.up,
  seed.up,
  sealSecrets.up,
  clearcote.up,
  hardwareIdentity.up,
  purchases.up,
  latePurchases.up,
  identitySlot.up,
];
