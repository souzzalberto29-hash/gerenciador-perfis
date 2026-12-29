import { Router } from 'express';

/** Navegador que não vem no instalador: situação e download. */
export function createEngineRoutes({ engines }) {
  const router = Router();

  router.get('/engine', async (req, res) => {
    res.json(await engines.status());
  });

  // Responde logo; o andamento e o erro, se houver, saem em GET /engine.
  router.post('/engine/download', async (req, res) => {
    res.status(202).json(await engines.download());
  });

  return router;
}
