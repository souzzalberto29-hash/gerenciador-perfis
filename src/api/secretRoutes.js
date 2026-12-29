import { Router } from 'express';
import { deleteOldCopies, listOldCopies } from '../db/oldCopies.js';
import { countUnprotected } from '../proxy/secrets.js';
import { ValidationError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/** Situação das senhas guardadas. Nenhuma resposta daqui traz um segredo. */
export function createSecretRoutes({ db }) {
  const router = Router();
  const status = () => ({ unprotected: countUnprotected(db), old_copies: listOldCopies(db.name) });

  router.get('/secrets', (req, res) => {
    res.json(status());
  });

  // Quem pede diz quais viu: uma cópia que apareceu depois da confirmação não some junto.
  router.post('/secrets/delete-old-copies', (req, res) => {
    const names = req.body?.names;
    if (!Array.isArray(names) || !names.length || names.some((name) => typeof name !== 'string')) {
      throw new ValidationError('Envie em "names" as cópias que quer apagar');
    }
    const deleted = deleteOldCopies(db.name, names);
    logger.info('Cópias antigas do banco apagadas', { deleted });
    res.json({ deleted, ...status() });
  });

  return router;
}
