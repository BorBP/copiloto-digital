# Escritorio

Base de Electron + React para las vistas de Atención, Cocina y Catálogo.

Los contenidos de la interfaz son datos ficticios claramente identificados. Todavía no hay conexión a canales, API ni PostgreSQL. La base permite trabajar en la presentación mientras se implementan los contratos y el backend.

Desde la raíz del repositorio:

```powershell
pnpm --filter @copiloto/desktop dev
pnpm --filter @copiloto/desktop typecheck
pnpm --filter @copiloto/desktop build
pnpm --filter @copiloto/desktop start
```

`dev` compila el proceso principal, inicia Vite en `http://127.0.0.1:5173` y abre Electron. Cerrar Electron detiene Vite. Los cambios React se actualizan durante el desarrollo; los cambios de `electron/main.ts` requieren reiniciar el comando.

`build` genera `dist/` y `dist-electron/`; `start` abre esa compilación. La generación de un instalador Windows se incorpora posteriormente: estos comandos todavía no producen un instalador distribuible.

El proceso renderer usa aislamiento de contexto y sandbox. No se habilita Node.js en la interfaz, no se incluye un puente IPC y no se guardan secretos en el frontend. Las ventanas nuevas, navegación arbitraria y permisos del navegador se bloquean por defecto.
