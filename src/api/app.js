import { fileURLToPath } from 'node:url';
import express from 'express';
import { errorHandler, notFound } from './errorHandler.js';
import { createRoutes } from './routes.js';
import { localOnly, pageHeaders } from './security.js';

const PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url));

export function createApp({ profileManager, browserLauncher, allowedOrigins = [] }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(localOnly(allowedOrigins));
  app.use(pageHeaders);
  app.use(express.static(PUBLIC_DIR));
  app.use(express.json());
  app.use(createRoutes({ profileManager, browserLauncher }));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
