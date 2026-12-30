import { ConflictError } from '../src/utils/errors.js';
import { logger } from '../src/utils/logger.js';

const CHECK_EVERY_MS = 15 * 60 * 1000;

/**
 * Procura versão nova ao abrir e a cada 15 minutos e baixa em segundo plano. Quem avisa é a
 * própria tela (public/update.js), que pergunta aqui se há versão pronta. Quem não clicar
 * recebe a atualização ao fechar o programa.
 */
export function createUpdater({ autoUpdater, stopBackend, getOpenCount, restart }) {
  let ready = null; // versão baixada e conferida
  let installing = false;
  let handedOver = false; // o instalador já foi chamado
  let timer = null;
  let lastLine = '';

  /** São muitas conferências por dia: só registra quando o resultado muda. */
  const log = (level, line) => {
    if (line !== lastLine) logger[level](line);
    lastLine = line;
  };

  autoUpdater.logger = null; // os eventos abaixo já vão para o nosso log
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', ({ version }) => {
    if (version === ready) return; // a mesma de antes, já baixada
    ready = null;
    log('info', `Baixando a versão ${version}`);
  });
  autoUpdater.on('update-not-available', () => log('info', 'Já está na versão mais nova'));
  autoUpdater.on('update-downloaded', ({ version }) => {
    ready = version;
    log('info', `Versão ${version} pronta para instalar`);
  });
  autoUpdater.on('error', (error) => {
    // Sem internet não é problema: tenta de novo mais tarde.
    log('warn', `Falha na atualização: ${error.message}`);
    // O instalador não abriu, e aqui já está tudo fechado: volta na versão atual.
    if (handedOver) restart();
  });

  async function finish() {
    try {
      await stopBackend(); // o instalador não consegue trocar arquivos em uso
    } catch (error) {
      logger.error('Erro ao encerrar para atualizar', error);
    }
    handedOver = true;
    autoUpdater.quitAndInstall(true, true); // sem perguntas, e abre de novo no final
  }

  const check = () => autoUpdater.checkForUpdates().catch(() => {}); // o evento "error" já registrou

  return {
    start() {
      check();
      timer = setInterval(check, CHECK_EVERY_MS);
    },
    describe: () => ({ version: ready, installing, open: getOpenCount() }),
    /** Responde na hora: a tela precisa receber o "ok" antes de o programa fechar. */
    install() {
      if (installing) return;
      if (!ready) throw new ConflictError('A versão nova ainda não terminou de baixar', 'UPDATE_NOT_READY');
      installing = true;
      clearInterval(timer);
      logger.info(`Instalando a versão ${ready}`);
      setImmediate(finish);
    },
  };
}
