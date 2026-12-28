import { Router } from 'express';
import { ConflictError } from '../utils/errors.js';

/** O Express 5 já encaminha erros de rotas async para o errorHandler. */
export function createRoutes({ profileManager, browserLauncher }) {
  const router = Router();
  const withStatus = (profile) => ({ ...profile, status: browserLauncher.getStatus(profile.id) });

  router.post('/profiles', async (req, res) => {
    const { name, proxy, fingerprint_config, tags, notes } = req.body ?? {};
    const profile = await profileManager.createProfile(name, proxy, { fingerprint_config, tags, notes });
    res.status(201).json(withStatus(profile));
  });

  router.get('/profiles', (req, res) => {
    res.json(profileManager.getAllProfiles().map(withStatus));
  });

  router.get('/profiles/:id', (req, res) => {
    res.json(withStatus(profileManager.getProfileById(req.params.id)));
  });

  // Proxy e fingerprint alterados com o navegador aberto valem na próxima abertura.
  router.put('/profiles/:id', (req, res) => {
    res.json(withStatus(profileManager.updateProfile(req.params.id, req.body)));
  });

  router.delete('/profiles/:id', async (req, res) => {
    const { id } = req.params;
    if (browserLauncher.isOpen(id)) {
      throw new ConflictError('Feche o navegador deste perfil antes de apagar', 'PROFILE_OPEN');
    }
    res.json(await profileManager.deleteProfile(id));
  });

  router.post('/profiles/:id/open', async (req, res) => {
    res.json(await browserLauncher.open(profileManager.getProfileById(req.params.id)));
  });

  router.post('/profiles/:id/close', async (req, res) => {
    const { id } = profileManager.getProfileById(req.params.id);
    await browserLauncher.close(id);
    res.json({ profileId: id, status: 'closed' });
  });

  router.post('/browsers/close-all', async (req, res) => {
    res.json(await browserLauncher.closeAll());
  });

  return router;
}
