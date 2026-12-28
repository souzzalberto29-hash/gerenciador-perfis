import cors from 'cors';
import { AppError } from '../utils/errors.js';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/**
 * Impede que um site aberto em qualquer navegador desta máquina (inclusive dentro
 * de um perfil) use a API para ler proxies ou apagar perfis. Só o CORS não basta:
 * ele esconde a resposta, mas o pedido já teria sido executado.
 */
export function localOnly(allowedOrigins) {
  return [
    (req, res, next) => {
      const { origin } = req.headers;
      const originOk = origin === undefined || allowedOrigins.includes(origin);
      if (LOCAL_HOSTS.has(req.hostname) && originOk) return next();
      next(new AppError('Origem não autorizada', { status: 403, code: 'FORBIDDEN_ORIGIN' }));
    },
    cors({ origin: allowedOrigins }),
  ];
}
