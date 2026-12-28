/** Erro esperado da aplicação: carrega o status HTTP e um código estável para a interface. */
export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', cause } = {}) {
    super(message, { cause });
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
  }
}

export class ValidationError extends AppError {
  constructor(message) {
    super(message, { status: 400, code: 'VALIDATION_ERROR' });
  }
}

export class NotFoundError extends AppError {
  constructor(message) {
    super(message, { status: 404, code: 'NOT_FOUND' });
  }
}

/** A ação não combina com o estado atual (ex.: abrir um perfil já aberto). */
export class ConflictError extends AppError {
  constructor(message, code = 'CONFLICT') {
    super(message, { status: 409, code });
  }
}

export class BrowserLaunchError extends AppError {
  constructor(message, cause) {
    super(message, { status: 500, code: 'BROWSER_LAUNCH_FAILED', cause });
  }
}
