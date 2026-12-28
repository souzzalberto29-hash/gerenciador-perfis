import cors from 'cors';
import { AppError } from '../utils/errors.js';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

export function pageHeaders(req, res, next) {
  // A interface só roda código próprio e não pode ser embutida em outro site.
  res.set('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.set('X-Content-Type-Options', 'nosniff');
  next();
}

/**
 * Impede que um site aberto em qualquer navegador desta máquina (inclusive dentro
 * de um perfil) use a API para ler proxies ou apagar perfis. Só o CORS não basta:
 * ele esconde a resposta, mas o pedido já teria sido executado.
 */
export function localOnly(allowedOrigins) {
  return [
    (req, res, next) => {
      const { origin } = req.headers;
      // A própria interface, servida por esta API, também manda Origin.
      const isOwnPage = origin === `http://${req.headers.host}`;
      const originOk = origin === undefined || isOwnPage || allowedOrigins.includes(origin);
      if (LOCAL_HOSTS.has(req.hostname) && originOk) return next();
      next(new AppError('Origem não autorizada', { status: 403, code: 'FORBIDDEN_ORIGIN' }));
    },
    cors({ origin: allowedOrigins }),
  ];
}
