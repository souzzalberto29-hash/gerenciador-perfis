import { loadConfig, loadEnvFile } from './config.js';
import { startServer } from './server.js';
import { logger } from './utils/logger.js';

loadEnvFile();

try {
  const backend = await startServer(loadConfig());
  logger.info(`API no ar em ${backend.url}`);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    logger.info('Encerrando: fechando navegadores...');
    try {
      const { failed } = await backend.stop();
      if (failed.length) logger.error('Não fecharam direito', failed);
      process.exit(failed.length ? 1 : 0);
    } catch (error) {
      logger.error('Erro ao encerrar', error);
      process.exit(1);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown);
} catch (error) {
  if (error.code === 'EADDRINUSE') logger.error('Porta já em uso. Mude PORT no .env.');
  else logger.error('Falha ao iniciar', error);
  process.exit(1);
}
