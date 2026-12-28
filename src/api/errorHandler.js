import { AppError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function notFound(req, res, next) {
  next(new NotFoundError(`Rota não encontrada: ${req.method} ${req.path}`));
}

/** Todo erro sai como { error: { code, message } }. O Express exige os 4 parâmetros. */
export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  const request = `${req.method} ${req.path}`;

  if (error instanceof AppError) {
    if (error.status >= 500) logger.error(`Falha em ${request}`, error);
    else logger.warn(`Pedido recusado: ${request}`, { code: error.code, message: error.message });
    return res.status(error.status).json({ error: { code: error.code, message: error.message } });
  }
  // Erros do leitor de JSON (corpo malformado ou grande demais).
  if (error.expose && error.status >= 400 && error.status < 500) {
    logger.warn(`Pedido recusado: ${request}`, { code: 'INVALID_BODY' });
    return res.status(error.status).json({
      error: { code: 'INVALID_BODY', message: 'Corpo do pedido inválido: envie um JSON válido' },
    });
  }
  // Inesperado: detalhe fica no log, não na resposta.
  logger.error(`Erro inesperado em ${request}`, error);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erro interno' } });
}
