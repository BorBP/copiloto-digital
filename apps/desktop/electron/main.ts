import { app, BrowserWindow, dialog, ipcMain, session } from 'electron';
import { fileURLToPath } from 'node:url';

const developmentUrl = 'http://127.0.0.1:5173';
const rendererUrl = new URL('../dist/index.html', import.meta.url).href;
const trustedRenderer = (url: string) =>
  url === rendererUrl ||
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
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
    },
  });

  let closeState = { dirty: false, pending: false, running: false };
  let showingCloseDialog = false;
  const receiveCloseState = (event: Electron.IpcMainEvent, state: unknown) => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      !trustedRenderer(event.senderFrame.url) ||
      !state ||
      typeof state !== 'object'
    )
      return;
    const value = state as Record<string, unknown>;
    closeState = {
      dirty: value['dirty'] === true,
      pending: value['pending'] === true,
      running: value['running'] === true,
    };
  };
  ipcMain.on('copiloto:close-state', receiveCloseState);
  window.once('closed', () => ipcMain.removeListener('copiloto:close-state', receiveCloseState));
  window.on('close', (event) => {
    if (!closeState.dirty && !closeState.pending && !closeState.running) return;
    event.preventDefault();
    if (showingCloseDialog) return;
    showingCloseDialog = true;
    const unresolved = closeState.pending || closeState.running;
    void dialog
      .showMessageBox(
        window,
        unresolved
          ? {
              type: 'warning',
              title: 'Operación sin resolver',
              message: 'Comprueba el resultado antes de cerrar.',
              detail:
                'Vuelve a la aplicación y resuelve la operación pendiente. Si Windows se cierra, inicia sesión con el mismo usuario y reintenta la solicitud conservada.',
              buttons: ['Volver a la aplicación'],
              defaultId: 0,
              cancelId: 0,
            }
          : {
              type: 'warning',
              title: 'Cambios sin guardar',
              message: 'Hay un formulario abierto sin guardar.',
              detail:
                'Si cierras, se descarta el formulario. Los pedidos ya guardados permanecen en el servidor.',
              buttons: ['Seguir trabajando', 'Descartar y cerrar'],
              defaultId: 0,
              cancelId: 0,
            },
      )
      .then((result) => {
        if (
          !unresolved &&
          result.response === 1 &&
          !closeState.pending &&
          !closeState.running &&
          !window.isDestroyed()
        )
          window.destroy();
      })
      .finally(() => {
        showingCloseDialog = false;
      });
  });

  // Reload/navigation must also respect the renderer's beforeunload guard.
  window.webContents.on('will-prevent-unload', (event) => {
    if (!closeState.dirty && !closeState.pending && !closeState.running) event.preventDefault();
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());

  const load =
    !app.isPackaged && process.env['COPILOTO_DESKTOP_DEV'] === '1'
      ? window.loadURL(developmentUrl)
      : window.loadFile(fileURLToPath(new URL('../dist/index.html', import.meta.url)));

  void load.catch((error: unknown) => {
    console.error('No se pudo abrir la interfaz de Copiloto Digital:', error);
    app.quit();
  });
}

void app.whenReady().then(() => {
  session.defaultSession.setPermissionCheckHandler(
    (contents, permission, _origin, details) =>
      permission === 'clipboard-sanitized-write' &&
      !!contents &&
      trustedRenderer(contents.getURL()) &&
      details.isMainFrame &&
      !!details.requestingUrl &&
      trustedRenderer(details.requestingUrl),
  );
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      permission === 'clipboard-sanitized-write' &&
        trustedRenderer(contents.getURL()) &&
        details.isMainFrame &&
        trustedRenderer(details.requestingUrl),
    ),
  );
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
