import os from 'node:os';
import { Router } from 'express';
import { parseChoice, prepareIdentity } from '../engine/hardwareIdentity.js';
import { ConflictError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { maskProxy } from '../utils/proxy.js';

const toMb = (bytes) => Math.round(bytes / 1024 / 1024);

/** O Express 5 já encaminha erros de rotas async para o errorHandler. */
export function createRoutes({ backupService, profileManager, browserLauncher, proxyService, proxyWatch, engines, settings, readPc }) {
  const router = Router();
  // Nenhuma resposta traz a senha do proxy. Devolver o texto escondido num PUT mantém a senha.
  const masked = (profile) => ({ ...profile, proxy: maskProxy(profile.proxy) });
  const withStatus = (profile) => ({ ...masked(profile), status: browserLauncher.getStatus(profile.id) });

  router.get('/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/status', (req, res) => {
    res.json({
      profiles: { total: profileManager.countProfiles(), open: browserLauncher.openCount },
      maxConcurrentBrowsers: browserLauncher.maxOpen,
      proxies_down: proxyWatch.describe(),
      // Os navegadores rodam em processos separados: aparecem no sistema, não em apiMb.
      memory: {
        apiMb: toMb(process.memoryUsage.rss()),
        systemUsedMb: toMb(os.totalmem() - os.freemem()),
        systemTotalMb: toMb(os.totalmem()),
      },
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  router.get('/settings', (req, res) => {
    res.json(settings.get());
  });

  router.put('/settings', (req, res) => {
    res.json(settings.set(req.body));
  });

  router.post('/profiles', async (req, res) => {
    const { name, proxy, proxy_id, fingerprint_config, tags, group_name, notes, engine } = req.body ?? {};
    const profile = await profileManager.createProfile(name, proxy, { proxy_id, fingerprint_config, tags, group_name, notes, engine });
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
    backupService.assertNotRestoring(req.params.id);
    const engine = req.body?.engine;
    if (engine !== undefined && browserLauncher.isOpen(req.params.id) && engine !== profileManager.getProfileById(req.params.id).engine) {
      throw new ConflictError('Feche o perfil antes de trocar o navegador dele', 'PROFILE_OPEN');
    }
    res.json(withStatus(profileManager.updateProfile(req.params.id, req.body)));
  });

  router.put('/labels', (req, res) => {
    res.json(profileManager.changeLabel(req.body, (id) => backupService.assertNotRestoring(id)));
  });

  // Vai para a lixeira. Apagar de vez é em DELETE /trash/:id.
  router.delete('/profiles/:id', (req, res) => {
    const { id } = req.params;
    backupService.assertNotRestoring(id);
    if (browserLauncher.isOpen(id)) {
      throw new ConflictError('Feche o navegador deste perfil antes de apagar', 'PROFILE_OPEN');
    }
    res.json(profileManager.trashProfile(id));
  });

  router.get('/trash', (req, res) => {
    res.json(profileManager.getTrash().map(masked));
  });

  router.post('/trash/:id/restore', (req, res) => {
    backupService.assertNotRestoring(req.params.id);
    res.json(withStatus(profileManager.restoreProfile(req.params.id)));
  });

  router.delete('/trash/:id', async (req, res) => {
    backupService.assertNotRestoring(req.params.id);
    res.json(await profileManager.deleteProfile(req.params.id));
  });

  router.post('/profiles/:id/open', async (req, res) => {
    // Antes do proxy: sem o navegador, não adianta testar nem perguntar sobre o país.
    const choice = parseChoice(req.body?.identity);
    const current = profileManager.getProfileById(req.params.id);
    await engines.get(current.engine);
    const { identity, save, pc } = await prepareIdentity(current, choice, readPc);
    // Fuso e idioma saem do proxy. { "force": true } confirma um COUNTRY_CHANGED.
    // { "shared_ip": "ask" } pede o aviso de IP repetido. A opção de não abrir vale para qualquer pedido de perfil com proxy.
    const profile = await proxyService.prepareOpen(() => profileManager.getProfileById(req.params.id), {
      force: req.body?.force === true, askSharedIp: req.body?.shared_ip === 'ask',
    });
    const opened = await browserLauncher.open(identity ? { ...profile, identity } : profile);
    profileManager.recordOpened(profile.id, opened.engineVersion);
    if (save) profileManager.saveIdentity(profile.id, save);
    res.json(opened);
    if (identity?.gpu) engines.checkGpu(identity.gpu.maker, pc).catch((error) => logger.warn('Não foi possível medir a placa de vídeo', { reason: error.message }));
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
