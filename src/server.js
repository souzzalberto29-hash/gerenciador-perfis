import { once } from 'node:events';
import path from 'node:path';
import { createAccountBackend } from './account/accountServer.js';
import { createApp } from './api/app.js';
import { BackupService } from './backup/BackupService.js';
import { ProfileLocks } from './backup/ProfileLocks.js';
import { Appearance } from './core/Appearance.js';
import { AppSettings } from './core/AppSettings.js';
import { BrowserLauncher } from './core/BrowserLauncher.js';
import { ProfileManager } from './core/ProfileManager.js';
import { openDatabase } from './db/database.js';
import { ProxyService } from './proxy/ProxyService.js';
import { ProxyWatch } from './proxy/ProxyWatch.js';
import { PurchaseService } from './proxy/PurchaseService.js';
import { ProxyStore } from './proxy/ProxyStore.js';
import { createEngineCatalog } from './engine/catalog.js';
import { EngineInstaller } from './engine/EngineInstaller.js';
import { GpuCheck } from './engine/gpuCheck.js';
import { logger } from './utils/logger.js';

/** Abre o banco e monta a API de uma pasta de dados, sem ligar a porta. */
async function createBackend(config) {
  // Antes do banco: se o motor for inválido, nada fica aberto para trás.
  const enginesDir = config.enginesPath ?? path.join(path.dirname(config.dbPath), 'engines');
  const gpuCheck = new GpuCheck({ file: path.join(enginesDir, 'placas.json') });
  const installer = new EngineInstaller({
    dir: enginesDir, release: config.engineRelease,
  });
  const engines = createEngineCatalog({
    configured: config.browserEngine,
    installer,
    gpuCheck,
    language: config.defaultLanguage,
    headless: config.headless,
    channel: config.browserChannel,
  });
  await installer.clean().catch((error) => logger.error('Falha ao limpar restos de download', error));
  const db = openDatabase(config.dbPath);
  const proxyStore = new ProxyStore(db);
  const profileManager = new ProfileManager({ db, profilesDir: config.profilesPath, proxyStore, defaultEngine: engines.defaultEngine, maxProfiles: config.maxProfiles });
  const locks = new ProfileLocks((id) => browserLauncher.isOpen(id));
  const browserLauncher = new BrowserLauncher({
    beforeOpen: (id) => locks.beforeOpen(id),
    maxOpen: config.maxConcurrentBrowsers,
    getEngine: (name) => engines.get(name),
  });
  const settings = new AppSettings(path.dirname(config.dbPath));
  const appearance = config.appearance ?? new Appearance(path.dirname(config.dbPath), config.onAppearance);
  const proxyService = new ProxyService({
    store: proxyStore, settings, browserLauncher, lookupUrl: config.ipLookupUrl, pingUrl: config.proxyPingUrl, timeoutMs: config.proxyTimeoutMs,
    language: config.defaultLanguage, copyText: config.copyText,
  });
  const proxyWatch = new ProxyWatch({ service: proxyService, store: proxyStore, profileName: (id) => profileManager.getProfileById(id).name, everyMs: config.proxyWatchMs });
  const purchases = new PurchaseService({ db, proxyStore, profileManager, shop: config.shop });
  const backupService = new BackupService({
    db, dbPath: config.dbPath, profilesDir: config.profilesPath, proxyStore, locks,
    defaultDestination: config.backupPath, pickFolder: config.pickFolder,
    company: config.company, assertRoom: () => profileManager.assertRoom(),
  });
  await backupService.recover().catch((error) => logger.error('Falha ao arrumar restos de uma restauração', error));
  const app = createApp({ backupService, profileManager, browserLauncher, proxyStore, proxyService, proxyWatch, purchases, engines, settings, db, allowedOrigins: config.allowedOrigins, updates: config.updates, appearance, readPc: config.readPc });

  // O programa pode ficar dias aberto: confere ao ligar e depois a cada 6 horas.
  let purging = Promise.resolve();
  const purge = () => {
    purging = profileManager.purgeExpired().catch((error) => logger.error('Falha ao limpar a lixeira', error));
  };
  // Ao ligar, para o programa recém-atualizado buscar o navegador novo; depois, para repetir um download que falhou.
  let updating = Promise.resolve();
  const updateEngine = () => {
    updating = engines.update().catch((error) => logger.error('Falha ao atualizar o navegador', error));
  };
  purge();
  updateEngine();
  proxyWatch.start();
  if (config.backupPath) backupService.startSchedule();
  const purgeTimer = setInterval(() => { purge(); updateEngine(); }, 6 * 60 * 60 * 1000);

  /** Fecha os navegadores, espera `drain` (os pedidos em andamento) e só então fecha o banco. */
  async function stop(drain) {
    clearInterval(purgeTimer);
    proxyWatch.stop();
    const [result] = await Promise.all([browserLauncher.closeAll(), proxyService.stop(), installer.stop(), gpuCheck.stop(), backupService.stop(), purchases.stop()]);
    await drain?.();
    await Promise.all([purging, updating]);
    db.close();
    return result;
  }

  return {
    app, profileManager, browserLauncher, proxyStore, proxyService, proxyWatch, purchases, backupService, stop,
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
