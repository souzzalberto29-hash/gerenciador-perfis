import fs from 'node:fs';
import path from 'node:path';
import { copyDatabase } from '../db/database.js';
import { ACCOUNT_FILES, readJson, writeJson } from './files.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * A pasta de dados da empresa. A primeira que entrar neste PC fica com a pasta principal, e
 * portanto com os perfis de quem já usava o programa sem conta. As outras ganham empresas/<id>.
 */
export function companyDataDir(dataDir, companyId) {
  if (!UUID.test(companyId)) throw new Error('Identificação de empresa inválida');
  const ownerFile = path.join(dataDir, ACCOUNT_FILES.company);
  if (!fs.existsSync(ownerFile)) {
    const dbPath = path.join(dataDir, 'profiles.db');
    if (fs.existsSync(dbPath)) copyDatabase(dbPath);
    writeJson(ownerFile, { id: companyId });
  }
  const owner = readJson(ownerFile)?.id;
  // Sem saber de quem são os perfis, não os entrega a ninguém.
  if (!UUID.test(owner)) throw new Error(`O arquivo ${ownerFile} está estragado, e ele diz de quem são os perfis deste computador`);
  return owner === companyId ? dataDir : path.join(dataDir, 'empresas', companyId);
}
