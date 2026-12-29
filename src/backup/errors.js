import { AppError } from '../utils/errors.js';

/** Problema que o usuário resolve: a mensagem vai para a tela. */
export class BackupError extends AppError {
  constructor(message, code, { status = 409, cause } = {}) {
    super(message, { status, code, cause });
  }
}

export const noSpace = (cause) => new BackupError(
  'Não há espaço na pasta de destino. Os backups anteriores continuam inteiros. Libere espaço ou escolha outra pasta.',
  'BACKUP_NO_SPACE', { status: 507, cause },
);
export const noDestination = (cause) => new BackupError(
  'Não consegui usar a pasta de destino. Se ela fica num HD externo, ligue o HD. Se foi apagada ou mudou de lugar, escolha a pasta de novo.',
  'BACKUP_DESTINATION_MISSING', { cause },
);
export const corrupted = (detail) => new BackupError(
  `Este backup está danificado e não foi usado. Nada foi alterado. Tente um backup de outra data. (${detail})`, 'BACKUP_CORRUPTED',
);
/** O perfil foi aberto no meio da cópia: não é defeito. */
export class Interrupted extends Error {}
