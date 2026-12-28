import { dialog } from 'electron';
import electronUpdater from 'electron-updater';
import { logger } from '../src/utils/logger.js';

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

/**
 * Procura versão nova ao abrir e a cada 4 horas, baixa em segundo plano e avisa.
 * Quem escolher "Depois" recebe a atualização ao fechar o programa.
 */
export function startUpdater({ getWindow, stopBackend }) {
  const { autoUpdater } = electronUpdater;
  autoUpdater.logger = null; // os eventos abaixo já vão para o nosso log
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', ({ version }) => logger.info(`Baixando a versão ${version}`));
  autoUpdater.on('update-not-available', () => logger.info('Já está na versão mais nova'));
  // Sem internet não é problema: tenta de novo mais tarde.
  autoUpdater.on('error', (error) => logger.warn('Falha na atualização', { message: error.message }));

  autoUpdater.on('update-downloaded', async ({ version }) => {
    logger.info(`Versão ${version} pronta para instalar`);
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'info',
      message: `A versão ${version} está pronta`,
      detail: 'Reiniciar fecha os navegadores abertos. Seus perfis e logins continuam salvos.',
      buttons: ['Reiniciar agora', 'Depois'],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return;
    try {
      await stopBackend(); // o instalador não consegue trocar arquivos em uso
    } catch (error) {
      logger.error('Erro ao encerrar para atualizar', error);
    }
    autoUpdater.quitAndInstall(true, true); // sem perguntas, e abre de novo no final
  });

  const check = () => autoUpdater.checkForUpdates().catch(() => {}); // o evento "error" já registrou
  check();
  setInterval(check, CHECK_EVERY_MS);
}
