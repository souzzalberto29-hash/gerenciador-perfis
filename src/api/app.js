import { fileURLToPath } from 'node:url';
import express from 'express';
import { NotFoundError } from '../utils/errors.js';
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
export function createFrontDoor(allowedOrigins = [], updates = null) {
  const app = express();
  app.disable('x-powered-by');
  app.use(localOnly(allowedOrigins));
  app.use(pageHeaders);
  app.use(express.static(PUBLIC_DIR));
  // Antes do login: quem ainda não entrou também precisa receber a versão nova. Fora do aplicativo não há o que instalar.
  app.get('/update', (req, res) => {
    res.json(updates?.describe() ?? { version: null, installing: false, open: 0 });
  });
  app.post('/update/install', (req, res) => {
    if (!updates) throw new NotFoundError('Atualizar só funciona no aplicativo');
    updates.install();
    res.json({ installing: true });
  });
  return app;
}

export function createApp({ backupService, profileManager, browserLauncher, proxyStore, proxyService, proxyWatch, purchases, engines, settings, db, allowedOrigins, updates, readPc }) {
  const app = createFrontDoor(allowedOrigins, updates);
  app.use('/proxies/import', express.json({ limit: '2mb' })); // listas grandes passam do limite padrão
  app.use(express.json());
  app.use(createRoutes({ backupService, profileManager, browserLauncher, proxyService, proxyWatch, engines, settings, readPc }));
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
