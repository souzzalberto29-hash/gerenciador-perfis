import { once } from 'node:events';
import path from 'node:path';
import { createApp } from './api/app.js';
import { BackupService } from './backup/BackupService.js';
import { ProfileLocks } from './backup/ProfileLocks.js';
import { BrowserLauncher } from './core/BrowserLauncher.js';
import { ProfileManager } from './core/ProfileManager.js';
import { openDatabase } from './db/database.js';
import { ProxyService } from './proxy/ProxyService.js';
import { ProxyStore } from './proxy/ProxyStore.js';
import { createEngineCatalog } from './engine/catalog.js';
import { EngineInstaller } from './engine/EngineInstaller.js';
import { logger } from './utils/logger.js';

/**
 * Monta e liga tudo. Separado do index.js para o Electron (e os testes)
 * poderem iniciar o backend dentro do próprio processo.
 */
export async function startServer(config) {
  if (config.logPath) logger.setFile(config.logPath);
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
  const profileManager = new ProfileManager({ db, profilesDir: config.profilesPath, proxyStore, defaultEngine: engines.defaultEngine });
  const locks = new ProfileLocks((id) => browserLauncher.isOpen(id));
  const browserLauncher = new BrowserLauncher({
    beforeOpen: (id) => locks.beforeOpen(id),
    maxOpen: config.maxConcurrentBrowsers,
    getEngine: (name) => engines.get(name),
  });
  const proxyService = new ProxyService({
    store: proxyStore, browserLauncher, lookupUrl: config.ipLookupUrl, timeoutMs: config.proxyTimeoutMs,
    language: config.defaultLanguage,
  });
  const backupService = new BackupService({
    db, dbPath: config.dbPath, profilesDir: config.profilesPath, proxyStore, locks,
    defaultDestination: config.backupPath, pickFolder: config.pickFolder,
  });
  await backupService.recover().catch((error) => logger.error('Falha ao arrumar restos de uma restauração', error));
  const app = createApp({ backupService, profileManager, browserLauncher, proxyStore, proxyService, engines, db, allowedOrigins: config.allowedOrigins });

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
  if (config.backupPath) backupService.startSchedule();
  const purgeTimer = setInterval(purge, 6 * 60 * 60 * 1000);

  /** Para de aceitar pedidos, fecha os navegadores e só então fecha o banco. */
  async function stop() {
    clearInterval(purgeTimer);
    const serverClosed = new Promise((resolve) => server.close(resolve));
    const [result] = await Promise.all([browserLauncher.closeAll(), proxyService.stop(), installer.stop(), backupService.stop()]);
    server.closeAllConnections();
    await serverClosed;
    await purging;
    db.close();
    return result;
  }

  const url = `http://${config.host}:${server.address().port}`;
  return { url, profileManager, browserLauncher, proxyStore, proxyService, backupService, stop };
}
