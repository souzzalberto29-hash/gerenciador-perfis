import { fileURLToPath } from 'node:url';
import express from 'express';
import { errorHandler, notFound } from './errorHandler.js';
import { createEngineRoutes } from './engineRoutes.js';
import { createProxyRoutes } from './proxyRoutes.js';
import { createRoutes } from './routes.js';
import { createSecretRoutes } from './secretRoutes.js';
import { localOnly, pageHeaders } from './security.js';

const PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url));

export function createApp({ profileManager, browserLauncher, proxyStore, proxyService, engines, db, allowedOrigins = [] }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(localOnly(allowedOrigins));
  app.use(pageHeaders);
  app.use(express.static(PUBLIC_DIR));
  app.use('/proxies/import', express.json({ limit: '2mb' })); // listas grandes passam do limite padrão
  app.use(express.json());
  app.use(createRoutes({ profileManager, browserLauncher, proxyService, engines }));
  app.use(createProxyRoutes({ proxyStore, proxyService }));
  app.use(createEngineRoutes({ engines }));
  app.use(createSecretRoutes({ db }));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
