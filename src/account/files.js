import { randomBytes } from 'node:crypto';
import fs from 'node:fs';

/** Dizem quem está usando este PC. Não são dados da empresa: ficam fora do backup. */
export const ACCOUNT_FILES = Object.freeze({ company: 'empresa.json', installation: 'instalacao.json', session: 'sessao.json' });

/** @returns {object|null} null = não existe ou não é um JSON */
export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** Troca o arquivo inteiro de uma vez: uma queda de energia não deixa metade. */
export function writeJson(file, data) {
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(data)}\n`, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
