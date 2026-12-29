import { once } from 'node:events';
import path from 'node:path';
import { createAccountBackend } from './account/accountServer.js';
import { createApp } from './api/app.js';
import { BrowserLauncher } from './core/BrowserLauncher.js';
import { ProfileManager } from './core/ProfileManager.js';
import { openDatabase } from './db/database.js';
import { ProxyService } from './proxy/ProxyService.js';
import { ProxyStore } from './proxy/ProxyStore.js';
import { createEngineCatalog } from './engine/catalog.js';
import { EngineInstaller } from './engine/EngineInstaller.js';
import { logger } from './utils/logger.js';

/** Abre o banco e monta a API de uma pasta de dados, sem ligar a porta. */
async function createBackend(config) {
  // Antes do banco: se o motor for inválido, nada fica aberto para trás.
  const installer = new EngineInstaller({
    dir: config.enginesPath ?? path.join(path.dirname(config.dbPath), 'engines'), release: config.engineRelease,
  });
  const engines = createEngineCatalog({
    configured: config.browserEngine,
    installer,
    language: config.defaultLanguage,
    headless: config.headless,
    channel: config.browserChannel,
  });
  await installer.clean().catch((error) => logger.error('Falha ao limpar restos de download', error));
  const db = openDatabase(config.dbPath);
  const proxyStore = new ProxyStore(db);
  const profileManager = new ProfileManager({ db, profilesDir: config.profilesPath, proxyStore, defaultEngine: engines.defaultEngine, maxProfiles: config.maxProfiles });
  const browserLauncher = new BrowserLauncher({
    maxOpen: config.maxConcurrentBrowsers,
    getEngine: (name) => engines.get(name),
  });
  const proxyService = new ProxyService({
    store: proxyStore, browserLauncher, lookupUrl: config.ipLookupUrl, timeoutMs: config.proxyTimeoutMs,
    language: config.defaultLanguage,
  });
  const app = createApp({ profileManager, browserLauncher, proxyStore, proxyService, engines, db, allowedOrigins: config.allowedOrigins });

  // O programa pode ficar dias aberto: confere ao ligar e depois a cada 6 horas.
  let purging = Promise.resolve();
  const purge = () => {
    purging = profileManager.purgeExpired().catch((error) => logger.error('Falha ao limpar a lixeira', error));
  };
  purge();
  const purgeTimer = setInterval(purge, 6 * 60 * 60 * 1000);

  /** Fecha os navegadores, espera `drain` (os pedidos em andamento) e só então fecha o banco. */
  async function stop(drain) {
    clearInterval(purgeTimer);
    const [result] = await Promise.all([browserLauncher.closeAll(), proxyService.stop(), installer.stop()]);
    await drain?.();
    await purging;
    db.close();
    return result;
  }

  return {
    app, profileManager, browserLauncher, proxyStore, proxyService, stop,
    get openCount() {
      return browserLauncher.openCount;
    },
  };
}

/**
 * Monta e liga tudo. Separado do index.js para o Electron (e os testes)
 * poderem iniciar o backend dentro do próprio processo. Com `config.account`, pede login.
 */
export async function startServer(config) {
  if (config.logPath) logger.setFile(config.logPath);
  const backend = config.account ? await createAccountBackend(config, createBackend) : await createBackend(config);

  const server = backend.app.listen(config.port, config.host);
  try {
    await once(server, 'listening'); // rejeita se a porta estiver ocupada
  } catch (error) {
    await backend.stop();
    throw error;
  }

  const { stop } = backend;
  return Object.assign(backend, {
    url: `http://${config.host}:${server.address().port}`,
    /** Para de aceitar pedidos antes de fechar o resto. */
    stop() {
      const serverClosed = new Promise((resolve) => server.close(resolve));
      return stop(() => {
        server.closeAllConnections();
        return serverClosed;
      });
    },
  });
}
