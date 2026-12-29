import { once } from 'node:events';
import { createApp } from './api/app.js';
import { BrowserLauncher } from './core/BrowserLauncher.js';
import { ProfileManager } from './core/ProfileManager.js';
import { openDatabase } from './db/database.js';
import { ProxyService } from './proxy/ProxyService.js';
import { ProxyStore } from './proxy/ProxyStore.js';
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
  const proxyStore = new ProxyStore(db);
  const profileManager = new ProfileManager({ db, profilesDir: config.profilesPath, proxyStore });
  const browserLauncher = new BrowserLauncher({
    maxOpen: config.maxConcurrentBrowsers,
    engine,
  });
  const proxyService = new ProxyService({
    store: proxyStore, browserLauncher, lookupUrl: config.ipLookupUrl, timeoutMs: config.proxyTimeoutMs,
    language: config.defaultLanguage,
  });
  const app = createApp({ profileManager, browserLauncher, proxyStore, proxyService, allowedOrigins: config.allowedOrigins });

  const server = app.listen(config.port, config.host);
  try {
    await once(server, 'listening'); // rejeita se a porta estiver ocupada
  } catch (error) {
    db.close();
    throw error;
  }

  // O programa pode ficar dias aberto: confere ao ligar e depois a cada 6 horas.
  let purging = Promise.resolve();
  const purge = () => {
    purging = profileManager.purgeExpired().catch((error) => logger.error('Falha ao limpar a lixeira', error));
  };
  purge();
  const purgeTimer = setInterval(purge, 6 * 60 * 60 * 1000);

  /** Para de aceitar pedidos, fecha os navegadores e só então fecha o banco. */
  async function stop() {
    clearInterval(purgeTimer);
    const serverClosed = new Promise((resolve) => server.close(resolve));
    const [result] = await Promise.all([browserLauncher.closeAll(), proxyService.stop()]);
    server.closeAllConnections();
    await serverClosed;
    await purging;
    db.close();
    return result;
  }

  const url = `http://${config.host}:${server.address().port}`;
  return { url, profileManager, browserLauncher, proxyStore, proxyService, stop };
}
