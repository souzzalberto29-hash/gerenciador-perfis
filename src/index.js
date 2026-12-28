import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { startServer } from './server.js';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

try {
  const backend = await startServer(loadConfig());
  console.log(`API no ar em ${backend.url}`);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log('Fechando navegadores...');
    try {
      const { failed } = await backend.stop();
      if (failed.length) console.error('Não fecharam direito:', failed);
      process.exit(failed.length ? 1 : 0);
    } catch (error) {
      console.error('Erro ao encerrar:', error);
      process.exit(1);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown);
} catch (error) {
  console.error(error.code === 'EADDRINUSE' ? 'Porta já em uso. Mude PORT no .env.' : error);
  process.exit(1);
}
