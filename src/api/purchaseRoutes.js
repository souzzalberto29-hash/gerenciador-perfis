import { Router } from 'express';

/** Nenhuma resposta daqui traz a senha da proxy comprada. */
export function createPurchaseRoutes({ purchases }) {
  const router = Router();

  router.get('/purchases', (req, res) => {
    res.json(purchases.describe());
  });

  router.get('/purchases/catalog', async (req, res) => {
    res.json(await purchases.catalog());
  });

  router.post('/purchases', async (req, res) => {
    res.status(201).json(await purchases.buy(req.body));
  });

  router.get('/purchases/:id', async (req, res) => {
    res.json(await purchases.order(req.params.id));
  });

  router.post('/proxies/:id/renew', async (req, res) => {
    res.status(201).json(await purchases.renew(req.params.id));
  });

  return router;
}
