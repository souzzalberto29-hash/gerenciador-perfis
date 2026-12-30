import { Router } from 'express';

/** Nenhuma resposta daqui traz a senha ou o link de rotação: só has_password e has_rotation_url. */
export function createProxyRoutes({ proxyStore, proxyService }) {
  const router = Router();

  router.get('/proxies', (req, res) => {
    res.json(proxyStore.list());
  });

  router.post('/proxies', (req, res) => {
    res.status(201).json(proxyStore.create(req.body));
  });

  router.post('/proxies/import', (req, res) => {
    res.json(proxyStore.importList(req.body));
  });

  router.get('/proxies/:id', (req, res) => {
    res.json(proxyStore.get(req.params.id));
  });

  // Vale para todos os perfis que usam o proxy, na próxima abertura de cada um.
  router.put('/proxies/:id', (req, res) => {
    proxyService.assertIdle(req.params.id);
    res.json(proxyStore.update(req.params.id, req.body));
  });

  router.delete('/proxies/:id', (req, res) => {
    proxyService.assertIdle(req.params.id);
    res.json(proxyStore.delete(req.params.id));
  });

  // Proxy que não funciona é um resultado (last_test_ok: false), não um erro da API.
  router.post('/proxies/:id/test', async (req, res) => {
    res.json(await proxyService.test(req.params.id));
  });

  // POST, e não GET: só assim o pedido de outro site chega com a origem e é recusado.
  router.post('/proxies/:id/copy', (req, res) => {
    res.json(proxyService.copy(req.params.id));
  });

  router.post('/proxies/:id/rotate', async (req, res) => {
    res.json(await proxyService.rotate(req.params.id));
  });

  return router;
}
