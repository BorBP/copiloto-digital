# Escritorio

Cliente Electron + React conectado al backend de Boris para Atención, Cocina y Catálogo.

Requiere PostgreSQL migrado, la API activa y un usuario creado según [el contrato del backend](../../docs/API_BORIS.md). La aplicación usa los datos de esa API; no sustituye errores de conexión por ejemplos locales. Las conexiones reales a canales y LLM siguen pendientes.

Desde la raíz del repositorio:

```powershell
pnpm --filter @copiloto/desktop dev
pnpm --filter @copiloto/desktop typecheck
pnpm --filter @copiloto/desktop test
pnpm --filter @copiloto/desktop build
pnpm --filter @copiloto/desktop start
```

`dev` compila el proceso principal, inicia Vite en `http://127.0.0.1:5173` y abre Electron. Cerrar Electron detiene Vite. Los cambios React se actualizan durante el desarrollo; los cambios de `electron/main.ts` requieren reiniciar el comando.

`build` genera `dist/` y `dist-electron/`; `start` abre esa compilación. Desde la raíz, `pnpm package:windows` genera instalador NSIS y portable en Windows, con hashes y manifiesto. El backend se configura por separado; ver [operación y entrega](../../docs/OPERACION_CIERRE.md).

El renderer usa aislamiento de contexto y sandbox, con Node.js desactivado. El preload expone únicamente la comunicación restringida para proteger el cierre; valida la ventana y el marco de origen. Los tokens permanecen en memoria. Las ventanas nuevas, navegación arbitraria y permisos del navegador se bloquean por defecto.

## Configurar el backend

El valor predeterminado es `http://127.0.0.1:3001`. Para otro servidor, crear `apps/desktop/.env.local` (excluido de Git) con:

```dotenv
VITE_API_URL=https://api.example.org
```

Usar solo el origen, sin ruta, usuario, contraseña ni parámetros. HTTP se permite únicamente para loopback. Reiniciar desarrollo o recompilar para aplicar el cambio; Vite actualiza también la CSP con ese origen. La API debe autorizar el origen de desarrollo `http://127.0.0.1:5173` y el origen `null` del renderer compilado según su configuración de CORS. Esta variable es pública: nunca incluir secretos en variables `VITE_*`.

## Operación

1. Iniciar sesión con el usuario del local. El token permanece en memoria y no se guarda en disco.
2. En Atención, crear un pedido, elegir productos/cantidades y anotar observaciones. Delivery requiere dirección. El canal indica el origen registrado, sin realizar una conexión con el proveedor.
3. Guardar el borrador. Revisar el total calculado por el servidor, editar si corresponde y pulsar **Confirmar pedido**. Solo entonces aparece en cocina.
4. En Cocina, iniciar preparación y marcar listo. Atención/admin puede marcar entregado; cocina no recibe esa acción ni accede a Atención.
5. En Catálogo, marcar productos disponibles/agotados. Atención/admin puede pausar globalmente el asistente. En la bandeja puede tomar una conversación y reactivarla explícitamente.

Los datos se actualizan cada cinco segundos y mediante **Actualizar**. Un fallo mantiene los datos anteriores marcados como desactualizados. Una escritura no muestra éxito hasta recibir respuesta válida. Una operación sin resultado conocido bloquea nuevas escrituras y ofrece **Reintentar operación**, conservando exactamente cuerpo, UUID y versión. Un conflicto obliga a revisar la versión actual; para un borrador en edición, cerrarlo y abrirlo de nuevo antes de resolver los cambios.

Al expirar la sesión, reingresar con el mismo usuario conserva el formulario y la operación pendiente. Otro usuario obtiene un espacio nuevo. Cerrar sesión requiere resolver operaciones pendientes y cerrar el editor. El cierre normal está protegido si hay una operación incierta; su solicitud se conserva en un journal local por usuario/origen y puede recuperarse explícitamente después de reiniciar. No contiene tokens ni contraseñas. Un formulario no enviado puede descartarse al cerrar; los pedidos guardados persisten en PostgreSQL.

Para instalar desde cero, seguir la [guía de instalación](../../docs/INSTALACION.md) y el [README principal](../../README.md). Evidencia histórica: [avance del tramo 1](../../docs/historial/AVANCE_TRAMO1_BORIS.md); el [avance de Fabián](../../docs/historial/AVANCE_FABIAN.md) se conserva como antecedente.
