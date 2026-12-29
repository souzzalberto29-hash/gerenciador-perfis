import { Router } from 'express';

/** Backup e restauração são demorados: a resposta sai logo e o andamento aparece em GET /backup. */
export function createBackupRoutes({ backupService }) {
  const router = Router();

  router.get('/backup', async (req, res) => {
    res.json(await backupService.status());
  });

  router.put('/backup/settings', async (req, res) => {
    res.json(await backupService.configure(req.body));
  });

  // Só no aplicativo: abre a janela do Windows. "path" vem null se a pessoa cancelar.
  router.post('/backup/pick-folder', async (req, res) => {
    res.json({ path: await backupService.pickFolder() });
  });

  router.post('/backup/run', async (req, res) => {
    await backupService.start();
    res.status(202).json(await backupService.status());
  });

  router.get('/backup/list', async (req, res) => {
    res.json(await backupService.list());
  });

  router.get('/backup/list/:id', async (req, res) => {
    res.json(await backupService.get(req.params.id));
  });

  // Sem profile_id, restaura todos. Quem ainda existe só é trocado com { "overwrite": true }.
  router.post('/backup/list/:id/restore', async (req, res) => {
    const { profile_id: profileId, overwrite } = req.body ?? {};
    await backupService.startRestore(req.params.id, { profileId, overwrite: overwrite === true });
    res.status(202).json(await backupService.status());
  });

  router.post('/backup/undo/:id', async (req, res) => {
    await backupService.undo(req.params.id);
    res.json(await backupService.status());
  });

  return router;
}
