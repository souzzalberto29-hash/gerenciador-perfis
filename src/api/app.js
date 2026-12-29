import { fileURLToPath } from 'node:url';
import express from 'express';
import { createBackupRoutes } from './backupRoutes.js';
import { errorHandler, notFound } from './errorHandler.js';
import { createEngineRoutes } from './engineRoutes.js';
import { createPurchaseRoutes } from './purchaseRoutes.js';
import { createProxyRoutes } from './proxyRoutes.js';
import { createRoutes } from './routes.js';
import { createSecretRoutes } from './secretRoutes.js';
import { localOnly, pageHeaders } from './security.js';

const PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url));

/** O que vale para qualquer pedido: só desta máquina, com os cabeçalhos, e a interface. */
export function createFrontDoor(allowedOrigins = []) {
  const app = express();
  app.disable('x-powered-by');
  app.use(localOnly(allowedOrigins));
  app.use(pageHeaders);
  app.use(express.static(PUBLIC_DIR));
  return app;
}

export function createApp({ backupService, profileManager, browserLauncher, proxyStore, proxyService, purchases, engines, db, allowedOrigins, readPc }) {
  const app = createFrontDoor(allowedOrigins);
  app.use('/proxies/import', express.json({ limit: '2mb' })); // listas grandes passam do limite padrão
  app.use(express.json());
  app.use(createRoutes({ backupService, profileManager, browserLauncher, proxyService, engines, readPc }));
  app.use(createProxyRoutes({ proxyStore, proxyService }));
  app.use(createPurchaseRoutes({ purchases }));
  app.use(createEngineRoutes({ engines }));
  app.use(createSecretRoutes({ db }));
  app.use(createBackupRoutes({ backupService }));
  // Com login, quem responde é o src/account, antes de chegar aqui.
  app.get('/account', (req, res) => {
    res.json({ enabled: false });
  });
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
