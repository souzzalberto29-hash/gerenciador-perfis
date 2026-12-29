import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const OPTIONS = { maxBuffer: 32 * 1024 * 1024, windowsHide: true };
const LOCAL = /^(127\.|\[::1\]|0\.0\.0\.0|\[::\]|\*)/;

/** Processos do navegador que usa esta pasta de perfil, com a linha de comando. Só Windows. */
export async function browserProcesses(userDataDir) {
  const { stdout } = await run('powershell', ['-NoProfile', '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'chrome-headless-shell.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'], OPTIONS);
  const all = stdout.trim() ? [JSON.parse(stdout)].flat() : [];
  const mine = new Set(all.filter((p) => p.CommandLine?.includes(userDataDir)).map((p) => p.ProcessId));
  for (let before = -1; before !== mine.size;) {
    before = mine.size;
    for (const p of all) if (mine.has(p.ParentProcessId)) mine.add(p.ProcessId);
  }
  return all.filter((p) => mine.has(p.ProcessId));
}

/** Linhas TCP do netstat com destino fora desta máquina: { pid, remote }. */
export function parseNetstat(text) {
  return text.split(/\r?\n/).map((line) => line.trim().split(/\s+/))
    .filter(([protocol, , remote, , pid]) => protocol === 'TCP' && pid && !LOCAL.test(remote))
    .map(([, , remote, , pid]) => ({ pid: Number(pid), remote }));
}

/**
 * Vigia para onde o navegador conecta, visto pelo Windows e não pelo navegador.
 * Pega também a tentativa que ainda não conectou, em IPv4 e IPv6. Não vê o destino de UDP.
 */
export function watchConnections(everyMs = 400) {
  const seen = new Map(); // "pid remoto" -> { pid, remote }
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      const { stdout } = await run('netstat', ['-ano'], OPTIONS);
      for (const item of parseNetstat(stdout)) seen.set(`${item.pid} ${item.remote}`, item);
      await new Promise((resolve) => { setTimeout(resolve, everyMs); });
    }
  })();
  loop.catch(() => {}); // quem mostra a falha é o stop()
  return {
    /** Destinos dos processos informados, sem repetir. */
    remotes: (pids) => [...new Set([...seen.values()].filter((s) => pids.has(s.pid)).map((s) => s.remote))],
    async stop() { stopped = true; await loop; },
  };
}
