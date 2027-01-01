import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, Menu, nativeTheme, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { loadConfig } from '../src/config.js';
import { logger } from '../src/utils/logger.js';
import { createUpdater } from './updater.js';

/**
 * Onde a versão 1.0.0 guarda os dados: o Electron usou o "name" do package.json, e não o nome da tela.
 * Conferido instalando a 1.0.0 num Windows limpo. Mudar esta linha
 * faria os perfis de todo mundo sumirem da tela.
 */
const DATA_FOLDER = 'gerenciador-perfis';
if (app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), DATA_FOLDER));
}

let backend = null;
let mainWindow = null;
let stopped = false;

/** Fecha navegadores, API e banco. Pode ser chamada mais de uma vez. */
async function stopBackend() {
  if (stopped) return;
  stopped = true;
  const { failed } = (await backend?.stop()) ?? { failed: [] };
  if (failed.length) logger.error('Não fecharam direito', failed);
}

/** Janela do Windows para escolher a pasta do backup. Devolve null se cancelar. */
async function pickFolder() {
  const { filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Pasta do backup', properties: ['openDirectory', 'createDirectory'],
  });
  return filePaths[0] ?? null;
}

function createWindow(url, accountUrl) {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 820,
    minWidth: 560,
    minHeight: 420,
    title: `Ads Profiles ${app.getVersion()}`,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  mainWindow.on('page-title-updated', (event) => event.preventDefault()); // mantém a versão no título
  // Esta janela só mostra a nossa interface: nada de abrir ou navegar para sites aqui.
  // O site da conta abre no navegador normal da pessoa.
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (accountUrl && new URL(target).origin === accountUrl) shell.openExternal(target);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event) => {
    if (new URL(event.url).origin !== url) event.preventDefault();
  });

  mainWindow.on('close', (event) => {
    const open = stopped ? 0 : backend.openCount;
    if (!open) return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question',
      message: `Fechar também ${open === 1 ? 'o navegador aberto' : `os ${open} navegadores abertos`}?`,
      detail: 'Os logins ficam salvos.',
      buttons: ['Fechar tudo', 'Cancelar'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 1) event.preventDefault();
  });
  return mainWindow.loadURL(url);
}

async function start() {
  await app.whenReady();
  Menu.setApplicationMenu(null);

  const dataRoot = app.getPath('userData');
  if (app.isPackaged) {
    // O Chromium dos perfis vai dentro do instalador, na versão que foi testada.
    // Precisa ser definido antes de o Playwright ser carregado.
    process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(process.resourcesPath, 'browsers');
  }
  const { startServer } = await import('../src/server.js');
  // Instalado, ignora as variáveis do Windows: o servidor de contas é sempre o do produto.
  const { ACCOUNT_URL, ACCOUNT_PUBLIC_KEY } = app.isPackaged ? {} : process.env;
  // Porta 0 = qualquer uma livre: não briga com outros programas.
  const config = loadConfig({ DATA_DIR: path.join(dataRoot, 'dados'), PORT: '0', ACCOUNT_URL, ACCOUNT_PUBLIC_KEY });
  const updates = app.isPackaged ? createUpdater({
    autoUpdater: electronUpdater.autoUpdater,
    stopBackend,
    getOpenCount: () => backend?.openCount ?? 0,
    restart() {
      app.relaunch();
      app.quit();
    },
  }) : null;
  backend = await startServer({
    ...config,
    logPath: path.join(dataRoot, 'logs', 'app.log'),
    pickFolder,
    copyText: (text) => clipboard.writeText(text),
    updates,
    // A barra da janela acompanha o tema escolhido. Os navegadores dos perfis não mudam.
    onAppearance({ theme }) { nativeTheme.themeSource = theme; },
  });
  logger.info(`Aplicativo ${app.getVersion()} iniciado`);
  await createWindow(backend.url, config.account?.url);
  updates?.start();
}

// Duas cópias abertas brigariam pelas mesmas pastas de perfil.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (stopped || !backend) return;
    event.preventDefault(); // espera os navegadores gravarem tudo e só então sai
    stopBackend()
      .catch((error) => logger.error('Erro ao encerrar', error))
      .finally(() => app.quit());
  });
  start().catch((error) => {
    logger.error('Falha ao iniciar', error);
    dialog.showErrorBox('Não foi possível iniciar', error.message);
    app.quit();
  });
}
