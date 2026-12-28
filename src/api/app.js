import express from 'express';
import { errorHandler, notFound } from './errorHandler.js';
import { createRoutes } from './routes.js';
import { localOnly } from './security.js';

export function createApp({ profileManager, browserLauncher, allowedOrigins = [] }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(localOnly(allowedOrigins));
  app.use(express.json());
  app.use(createRoutes({ profileManager, browserLauncher }));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
