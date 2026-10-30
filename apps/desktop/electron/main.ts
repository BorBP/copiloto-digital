import { app, BrowserWindow, session } from 'electron';
import { fileURLToPath } from 'node:url';

const developmentUrl = 'http://127.0.0.1:5173';
const rendererUrl = new URL('../dist/index.html', import.meta.url).href;
const trustedRenderer = (url: string) => url === rendererUrl ||
  (!app.isPackaged && process.env['COPILOTO_DESKTOP_DEV'] === '1' && url === developmentUrl + '/');

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 920,
    minHeight: 650,
    title: 'Copiloto Digital',
    backgroundColor: '#f4f6f9',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  const load = !app.isPackaged && process.env['COPILOTO_DESKTOP_DEV'] === '1'
    ? window.loadURL(developmentUrl)
    : window.loadFile(fileURLToPath(new URL('../dist/index.html', import.meta.url)));

  void load.catch((error: unknown) => {
    console.error('No se pudo abrir la interfaz de Copiloto Digital:', error);
    app.quit();
  });
}

void app.whenReady().then(() => {
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    permission === 'clipboard-sanitized-write' && !!contents && trustedRenderer(contents.getURL()) &&
    details.isMainFrame && !!details.requestingUrl && trustedRenderer(details.requestingUrl));
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(permission === 'clipboard-sanitized-write' && trustedRenderer(contents.getURL()) &&
      details.isMainFrame && trustedRenderer(details.requestingUrl)));
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
