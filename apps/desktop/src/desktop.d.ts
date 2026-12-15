export {};
declare global {
  interface Window {
    copiloto?: {
      setCloseState(state: { dirty: boolean; pending: boolean; running: boolean }): void;
    };
  }
}
