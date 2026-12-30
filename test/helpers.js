import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';

/** Sobe o backend de verdade numa pasta temporária e porta livre. */
export async function startTestBackend(t, overrides = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'perfis-test-'));
  // O log continua indo para o arquivo; só não polui a saída dos testes.
  for (const level of ['debug', 'info', 'warn']) t.mock.method(console, level, () => {});
  const backend = await startServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(dir, 'profiles.db'),
    profilesPath: path.join(dir, 'profiles'),
    logPath: path.join(dir, 'app.log'),
    maxConcurrentBrowsers: 10,
    headless: true,
    allowedOrigins: [],
    proxyPingUrl: 'http://127.0.0.1:9/', // quem responde é o proxy falso
    ...overrides,
  });
  t.after(async () => {
    await backend.stop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const api = async (method, route, body, headers = {}) => {
    const res = await fetch(backend.url + route, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { ...backend, api, dir };
}
