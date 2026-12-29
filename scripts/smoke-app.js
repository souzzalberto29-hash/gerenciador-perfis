/**
 * Abre o aplicativo empacotado de verdade, cria um perfil e abre o navegador dele.
 * Usa uma pasta de dados temporária: não toca nos seus perfis.
 * Precisa de uma conta de teste em SMOKE_EMAIL e SMOKE_PASSWORD.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';

const { SMOKE_EMAIL, SMOKE_PASSWORD } = process.env;
if (!SMOKE_EMAIL || !SMOKE_PASSWORD) throw new Error('Defina SMOKE_EMAIL e SMOKE_PASSWORD com uma conta de teste');

const executablePath = process.argv[2]
  ?? fileURLToPath(new URL('../dist/win-unpacked/Ads Profiles.exe', import.meta.url));
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'perfis-app-'));
const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${dataDir}`], timeout: 60000 });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await page.getByLabel('E-mail').fill(SMOKE_EMAIL);
  await page.getByLabel('Senha', { exact: true }).fill(SMOKE_PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.getByRole('button', { name: 'Novo perfil' }).waitFor();
  // O navegador que vem no instalador não é oferecido na tela, e o Clearcote exige download: cria pela API.
  const created = await page.evaluate(async () => (await fetch('/profiles', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Teste', engine: 'playwright' }),
  })).status);
  assert.equal(created, 201);
  await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
  const row = page.locator('#rows tr');
  await row.getByRole('button', { name: 'Abrir', exact: true }).click();
  await page.getByText('1 de 10', { exact: true }).waitFor();

  const browsersPath = await app.evaluate(() => process.env.PLAYWRIGHT_BROWSERS_PATH);
  assert.equal(path.resolve(browsersPath), path.join(path.dirname(path.resolve(executablePath)), 'resources', 'browsers'));
  await row.getByRole('button', { name: 'Fechar', exact: true }).click();
  await page.getByText('0 de 10', { exact: true }).waitFor();
  console.log(`Aplicativo ${await app.evaluate(({ app: a }) => a.getVersion())} OK`);
} finally {
  await app.close();
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
