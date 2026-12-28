import { once } from 'node:events';
import { createApp } from './api/app.js';
import { BrowserLauncher } from './core/BrowserLauncher.js';
import { ProfileManager } from './core/ProfileManager.js';
import { openDatabase } from './db/database.js';
import { createEngine } from './engine/index.js';
import { logger } from './utils/logger.js';

/**
 * Monta e liga tudo. Separado do index.js para o Electron (e os testes)
 * poderem iniciar o backend dentro do próprio processo.
 */
export async function startServer(config) {
  if (config.logPath) logger.setFile(config.logPath);
  // Antes do banco: se o motor for inválido, nada fica aberto para trás.
  const engine = createEngine({
    ...config.browserEngine,
    language: config.defaultLanguage,
    headless: config.headless,
    channel: config.browserChannel,
  });
  const db = openDatabase(config.dbPath);
  const profileManager = new ProfileManager({ db, profilesDir: config.profilesPath });
  const browserLauncher = new BrowserLauncher({
    maxOpen: config.maxConcurrentBrowsers,
    engine,
  });
  const app = createApp({ profileManager, browserLauncher, allowedOrigins: config.allowedOrigins });

  const server = app.listen(config.port, config.host);
  try {
    await once(server, 'listening'); // rejeita se a porta estiver ocupada
  } catch (error) {
    db.close();
    throw error;
  }

  /** Para de aceitar pedidos, fecha os navegadores e só então fecha o banco. */
  async function stop() {
    const serverClosed = new Promise((resolve) => server.close(resolve));
    const result = await browserLauncher.closeAll();
    server.closeAllConnections();
    await serverClosed;
    db.close();
    return result;
  }

  const url = `http://${config.host}:${server.address().port}`;
  return { url, profileManager, browserLauncher, stop };
}
