import { spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * Protege a chave com o DPAPI do Windows: só o mesmo usuário, no mesmo PC, consegue abrir.
 *
 * Usa o PowerShell que vem no Windows porque funciona igual no Node e no Electron, sem módulo
 * para compilar. A chave vai e volta por stdin e stdout: na linha de comando, qualquer
 * programa da máquina a veria.
 */
const TIMEOUT_MS = 15000;

const ASSEMBLY = 'System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a';
/** Só .NET, sem cmdlets: abre mais rápido e não depende dos módulos do PowerShell. */
const script = (action) => `
$ErrorActionPreference = 'Stop'
try {
  [void][Reflection.Assembly]::Load('${ASSEMBLY}')
  $data = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  ${action}
  [Console]::Out.Write([Convert]::ToBase64String($out))
  exit 0
} catch {
  [Console]::Out.Write($_.Exception.GetBaseException().HResult)
  exit 3
}`;

const PROTECT = script(`
  $out = [Security.Cryptography.ProtectedData]::Protect($data, $null, 'CurrentUser')
  $back = [Security.Cryptography.ProtectedData]::Unprotect($out, $null, 'CurrentUser')
  if ([Convert]::ToBase64String($back) -ne [Convert]::ToBase64String($data)) { exit 4 }`);
const UNPROTECT = script("$out = [Security.Cryptography.ProtectedData]::Unprotect($data, $null, 'CurrentUser')");

/** Arquivo não encontrado (a chave do outro PC), dados inválidos e chave de outro usuário. */
const NOT_OURS = new Set([0x80070002, 0x8007000d, 0x8009000b]);

function run(source, input) {
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  // Aberto de dentro do PowerShell 7, o 5.1 herdaria os módulos errados.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
  const { status, stdout } = spawnSync(
    path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', source],
    { input: input.toString('base64'), encoding: 'latin1', env, timeout: TIMEOUT_MS, windowsHide: true },
  );
  return { status, output: stdout ?? '' };
}

/** @returns {Buffer|null} null = o Windows não conseguiu agora. Já confere que dá para abrir de volta. */
export function protect(key) {
  const { status, output } = run(PROTECT, key);
  return status === 0 && output ? Buffer.from(output, 'base64') : null;
}

/** @returns {{ key: Buffer|null, notOurs: boolean }} notOurs = esta chave não abre aqui; senão, vale tentar de novo. */
export function unprotect(data) {
  const { status, output } = run(UNPROTECT, data);
  if (status === 0) return { key: Buffer.from(output, 'base64'), notOurs: false };
  return { key: null, notOurs: status === 3 && NOT_OURS.has(Number(output) >>> 0) };
}
