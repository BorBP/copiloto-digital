import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld(
  'copiloto',
  Object.freeze({
    setCloseState: (state: { dirty?: unknown; pending?: unknown; running?: unknown }) => {
      if (!state || typeof state !== 'object') return;
      ipcRenderer.send('copiloto:close-state', {
        dirty: state.dirty === true,
        pending: state.pending === true,
        running: state.running === true,
      });
    },
  }),
);
