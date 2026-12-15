# Integración de backend y escritorio hacia dev

Fecha: **30 de octubre de 2026**, America/Santiago.

La integración conjunta de Boris y Fabián está publicada en el [PR #2 hacia `dev`](https://github.com/BorBP/copiloto-digital/pull/2). Este registro describe las verificaciones locales del candidato; la revisión y la fusión remota siguen pendientes.

## Base y alcance

| Referencia | Contenido incorporado |
|---|---|
| `origin/dev`, base `7428bb0` | Estructura inicial del proyecto y herramientas compartidas. |
| Boris, `088794b` | API y PostgreSQL: roles/sesiones, catálogo, pedidos, confirmación humana, estados, historial, conversaciones, medición útil y recuperación verificable. |
| Fabián, `d0ed46f` | Escritorio conectado a la API: login, Atención, Cocina, Catálogo, revisión de borradores, confirmación, mensajes, disponibilidad y pausa/toma humana. |

La rama de integración es `codex/integrate-backend-desktop`. Se incorporó Boris mediante `0984e3c` y Fabián mediante `27c9d6a`, sin conflictos de fusión. La revisión final debe identificar el commit que incluya cualquier corrección y este registro; los hashes de las fusiones no sustituyen la identificación del candidato finalmente probado.

Los contratos compartidos conservan los campos que usa el escritorio. La UI utiliza token Bearer, DTOs `camelCase`, versiones, claves idempotentes y paginación de hasta 100 registros por petición. El rol cocina solo ve pedidos confirmados y su avance, inicia preparación y marca listo; atención/admin confirma y marca entregado. El backend comprueba esos permisos de manera independiente.

Las guías de cada módulo mantienen sus evidencias anteriores: [Boris](AVANCE_BORIS.md), [Fabián](AVANCE_FABIAN.md), [contrato API](../API_BORIS.md) y [operación PostgreSQL](../POSTGRESQL_BORIS.md). Esos resultados previos no acreditan automáticamente la combinación final de ambas ramas.

## Preparación y comandos de verificación

Ejecutar desde la raíz del candidato. Requiere Node.js 24, pnpm 11.25.0 y PostgreSQL configurado. Usar exclusivamente datos ficticios y una base dedicada a pruebas. Conservar `.env` existente y revisar la configuración sin copiar credenciales al registro.

```powershell
pnpm install --frozen-lockfile
pnpm check
```

`check` ejecuta tipos, pruebas unitarias y compilación de todos los paquetes. No demuestra por sí solo arranque de Electron, conexión a PostgreSQL ni interacción de la interfaz con los permisos reales.

Para integración de base de datos, definir explícitamente `DATABASE_URL` y `TEST_DATABASE_URL` para la base de pruebas elegida y aplicar las migraciones sobre esa base antes del ensayo:

```powershell
pnpm db:migrate
pnpm test:integration
```

La ausencia de `TEST_DATABASE_URL` puede omitir pruebas. Registrar tanto aprobaciones como omisiones: una ejecución con pruebas omitidas no cierra esta verificación.

Para la prueba de recuperación, mantener `TEST_DATABASE_URL` en un entorno de pruebas con permisos para crear bases. `RECOVERY_POSTGRES_CONTAINER` puede identificar el contenedor PostgreSQL; si se omite, el script descubre el servicio de Docker Compose.

```powershell
pnpm verify:recovery
```

El ensayo crea dos bases aisladas, ejecuta una fixture por HTTP, reinicia la API, verifica persistencia, exporta un respaldo con manifiesto SHA-256 y restaura para comparar datos. La limpieza debe limitarse a las bases creadas por esa ejecución. Conservar el reporte de `tmp/recovery/` y registrar su estado y la ausencia de fallos de limpieza. Los dumps, credenciales y tokens permanecen fuera de Git.

Para el recorrido de escritorio, utilizar una base de desarrollo/prueba migrada y usuarios ficticios para los tres roles. Consultar los pasos de creación en [API de Boris](../API_BORIS.md). Iniciar la API y el escritorio en dos terminales:

```powershell
# Terminal 1
pnpm dev:api
```

```powershell
# Terminal 2
pnpm dev:desktop
```

La API predeterminada es `http://127.0.0.1:3001`; el renderer de desarrollo usa `http://127.0.0.1:5173`. Si se configura otro backend mediante `VITE_API_URL`, comprobar que CSP y CORS permitan la conexión. `/health` comprueba el proceso; `/ready` comprueba conexión PostgreSQL y no reemplaza la validación de migraciones.

## Recorrido funcional por verificar sobre el candidato

Los siguientes controles de interacción manual permanecen abiertos hasta anotar su resultado sobre este candidato. La nueva prueba automatizada del cliente HTTP comprueba reglas, peticiones y persistencia, pero no pulsa botones ni inspecciona la ventana React/Electron. No marcar un control de UI como aprobado por una prueba de API o por evidencia de una rama anterior.

- [ ] Iniciar sesión con atención y consultar catálogo, conversaciones y pedidos persistidos.
- [ ] Crear un borrador con dos productos, cantidades y observaciones; comprobar que el total procede del servidor y que aún no aparece en cocina.
- [ ] Editar las cantidades o modalidad de entrega, guardar y revisar el resumen recalculado. Delivery debe exigir dirección.
- [ ] Confirmar mediante la acción explícita del trabajador y comprobar que el pedido aparece en cocina con canal, observaciones y datos de entrega.
- [ ] Entrar con cocina: la vista Atención y la acción de marcar entregado no están disponibles; solicitudes directas no autorizadas también son rechazadas por el servidor.
- [ ] Avanzar de confirmado a preparando y listo con cocina; completar entregado con atención o admin.
- [ ] Marcar un producto agotado antes de confirmar otro borrador y comprobar el bloqueo tanto en la UI como en la API.
- [ ] Cambiar el precio de un producto con admin por API y comprobar `PRICE_CHANGED` hasta editar/recalcular y volver a revisar el borrador.
- [ ] Usar una versión obsoleta y comprobar que el conflicto no sobrescribe datos actuales; recargar y resolver explícitamente.
- [ ] Probar doble clic y pérdida de respuesta: reintentar conservando la misma operación, cuerpo y UUID sin crear una segunda comanda.
- [ ] Comprobar que una sesión expirada requiere reautenticación y que el mismo usuario conserva trabajo pendiente dentro de la ventana; verificar logout.
- [ ] Leer mensajes como texto, tomar una conversación, reactivarla y comprobar la pausa global persistida. No interpretar esos estados como envío real al proveedor.
- [ ] Desconectar/reconectar la API y comprobar aviso de datos desactualizados y ausencia de éxito ficticio en escrituras.
- [ ] Consultar métricas de respuesta útil y filtros temporales por API: tiempos locales, cobertura explícita y valores sin muestras coherentes. La UI actual no requiere una pantalla de estas métricas.
- [x] Completar el verificador de recuperación y comprobar que la API restaurada conserva sesión, pedidos, líneas, mensajes, evaluación, historial e idempotencia; resultado automatizado documentado abajo.

Los formularios sin guardar y las operaciones pendientes se mantienen en memoria de la ventana; cerrar o reiniciar el escritorio no asegura su recuperación. La persistencia de los pedidos ya guardados se verifica en PostgreSQL.

## Resultados de esta integración

| Comprobación | Estado del candidato | Evidencia que se debe registrar |
|---|---|---|
| Instalación desde lockfile | Aprobada localmente. | `pnpm install --frozen-lockfile` completado. |
| `pnpm check` | Aprobado localmente. | Tipos y compilación correctos; 56 pruebas unitarias: 19 de contratos, 28 de API y 9 de escritorio. |
| `pnpm test:integration` | Aprobado localmente, sin omisiones. | 31 casos hoja; el ejecutor cuenta además dos contenedores de subpruebas y reporta 33. |
| Cliente de escritorio por HTTP real | Aprobado automáticamente, sin interacción de UI. | `apps/api/integration/desktop.test.ts`: cliente `Api`/`WriteQueue`, PostgreSQL real, pérdida simulada de respuesta después del commit y reintento con un solo pedido; recorrido atención → cocina → entregado, permisos, helpers e historial. |
| `pnpm verify:recovery` | Aprobado localmente. | Reporte `passed`: cinco controles en `true`, once tablas iguales, dos bases propias eliminadas y cero fallos de limpieza. |
| Arranque nativo de Electron en Windows | Verificado. | La aplicación abrió y mostró la pantalla de login, observada mediante control de interfaz. Este arranque no acredita el recorrido completo de pedidos mediante botones. |
| Interacción manual de escritorio/API | Pendiente sobre este candidato. | Comprobar los controles de UI anteriores y registrar roles, pasos, resultados y captura sin información sensible. |
| CI remoto del candidato | Consultar el check `quality` del commit actual. | [Checks del PR #2](https://github.com/BorBP/copiloto-digital/pull/2/checks); una ejecución anterior no acredita un commit posterior. |
| PR hacia `dev` | Publicado; revisión y fusión pendientes. | [PR #2](https://github.com/BorBP/copiloto-digital/pull/2), desde `codex/integrate-backend-desktop`. |

Reporte completo de recuperación: `tmp/recovery/recovery_2026-10-30T14-13-38-405Z_3a583dd6-e530-4cf4-8e5c-0a1d10abbf9f.json`, conservado fuera de Git. El [resumen versionado de esta comprobación](../evidencias/integracion-dev.json) está disponible. El reporte verifica flujo HTTP, persistencia tras reinicio, checksum del respaldo, igualdad de las once tablas restauradas y uso de la API restaurada con sesión, login y reintento. La comprobación de arranque nativo y el flujo automatizado HTTP son evidencias distintas; la interacción manual completa sigue pendiente.

Si una comprobación falla, registrar el fallo y la corrección, repetir lo afectado e identificar el nuevo commit. La evidencia debe corresponder a la última revisión que se pretende integrar.

## Revisión y promoción

El destino de este trabajo es `dev`, mediante el PR #2 desde `codex/integrate-backend-desktop`. Las reglas remotas comprobadas exigen el check `quality` y una aprobación de otro colaborador, también para administradores. Se conserva esa protección; publicar el candidato no equivale a aprobarlo ni a fusionarlo. El PR incluye los commits del PR #1 de Boris.

La promoción posterior de `dev` a `test` y `main`, y la etiqueta de entrega, requieren validar el conjunto del equipo según [el flujo de GitHub](../EQUIPO_GITHUB.md). No se deducen de la fusión local ni de la autorización para preparar esta integración.

## Límites del alcance

La integración reúne el backend y la interfaz ya desarrollados. Quedan pendientes el instalador y la instalación limpia de Windows, el ensayo con personal del local y la evaluación de negocio. Compilar Electron no acredita un instalador distribuible.

El backend admite el vínculo opcional `conversationId`, pero el formulario actual del escritorio no ofrece selector de conversación. Las métricas y la evaluación de respuesta útil están disponibles por API; no se incorporó una pantalla para esas operaciones en esta integración.

Las conexiones reales de WhatsApp, PedidosYa, Uber Eats y el asistente LLM pertenecen al trabajo de canales. Registrar un pedido con la etiqueta de un proveedor, guardar un mensaje saliente o desactivar la pausa global no acredita conectividad ni entrega externa. La medición útil existente usa tiempos de registro local y no promete costos, ahorro, reducción de errores ni retorno de inversión sin piloto.
