import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createFrontDoor } from '../api/app.js';
import { errorHandler } from '../api/errorHandler.js';
import { Appearance } from '../core/Appearance.js';
import { AccountService } from './AccountService.js';
import { companyDataDir } from './companyData.js';

const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

/**
 * O programa com login. Fica na frente da API de sempre, que só existe enquanto alguém está
 * dentro: sem conta não há banco aberto nem rota de perfil ou de proxy para responder.
 */
export async function createAccountBackend(config, createBackend) {
  const dataDir = path.dirname(config.dbPath);
  fs.mkdirSync(dataDir, { recursive: true });
  const appearance = new Appearance(dataDir, config.onAppearance);
  let company = null;

  const account = new AccountService({
    account: config.account,
    version,
    dataDir,
    now: config.now,
    async onEnter({ empresa }) {
      const dir = companyDataDir(dataDir, empresa.id);
      const owner = dir === dataDir;
      company = await createBackend({
        ...config,
        appearance,
        // A pasta principal pode ter sido configurada em outro lugar; as outras seguem o padrão.
        ...(!owner && {
          dbPath: path.join(dir, 'profiles.db'),
          profilesPath: path.join(dir, 'profiles'),
          backupPath: config.backupPath && `${config.backupPath} (${empresa.id.slice(0, 8)})`,
        }),
        company: { id: empresa.id, owner },
        shop: (route, body) => account.shop(route, body),
        enginesPath: config.enginesPath ?? path.join(dataDir, 'engines'), // navegadores baixados servem a todas
        maxProfiles: () => account.maxProfiles,
      });
    },
    onReady() {
      company.purchases.start();
    },
    async onLeave() {
      const leaving = company;
      company = null;
      await leaving?.stop();
    },
  });

  const app = createFrontDoor({ allowedOrigins: config.allowedOrigins, updates: config.updates, appearance });
  app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  const describe = () => ({ ...account.describe(), open: company?.openCount ?? 0 });
  app.get('/account', (req, res) => {
    res.json(describe());
  });
  // O leitor de JSON só vale aqui: nas outras rotas, quem lê o corpo é a API da empresa.
  app.post('/account/login', express.json(), async (req, res) => {
    await account.login(req.body);
    res.json(describe());
  });
  app.post('/account/logout', async (req, res) => {
    await account.logout();
    res.json(describe());
  });

  app.post('/account/support', express.json(), async (req, res) => {
    await account.support(req.body);
    res.json({ sent: true });
  });

  app.use((req, res, next) => {
    account.assertSignedIn();
    next();
  });
  app.post('/profiles/:id/open', async (req, res, next) => {
    await account.assertCanOpen();
    next();
  });
  // Quem acabou de aumentar o plano não espera a próxima confirmação. O limite em si é do ProfileManager.
  app.post(['/profiles', '/trash/:id/restore', '/backup/list/:id/restore', '/backup/undo/:id'], async (req, res, next) => {
    if (company?.profileManager.countProfiles() >= account.maxProfiles) await account.renew();
    next();
  });
  app.use((req, res, next) => {
    account.assertSignedIn(); // pode ter saído enquanto o servidor respondia
    company.app(req, res, next);
  });
  app.use(errorHandler);

  await account.start();
  return {
    app,
    account,
    get openCount() {
      return company?.openCount ?? 0;
    },
    get profileManager() {
      return company?.profileManager;
    },
    async stop(drain) {
      await account.stop();
      if (company) return company.stop(drain);
      await drain?.();
      return { closed: [], failed: [] };
    },
  };
}
