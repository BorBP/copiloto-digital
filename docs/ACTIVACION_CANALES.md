# Activación de canales y evidencia del tramo 2

Responsable único: **Boris Baier**. Fecha de preparación: **2 de noviembre de 2026**. Este documento prepara C2.2, C2.4 y C2.5 del [plan de cierre](historial/PLAN_CIERRE_BORIS_DOS_TRAMOS.md). La configuración y las pruebas sintéticas acreditan preparación técnica; cada prueba de proveedor y el piloto necesitan evidencia propia.

## Estado y matriz de habilitación

Las filas siguientes permanecen **pendientes de evidencia externa**. No se revisaron credenciales privadas ni se enviaron pedidos a plataformas al preparar esta guía. No deben marcarse completas por un resultado de `/ready`, una simulación, una firma fabricada en pruebas o la presencia de claves.

| Canal     | Activos y accesos necesarios                                                                                                                        | Prueba controlada/sandbox                                                                                                                                                   | Producción                                                                                  | Evidencia por completar                                                                                                                                                      |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WhatsApp  | Aplicación/cuenta, teléfono vinculado, secretos/tokens vigentes, versión Graph permitida, webhook HTTPS registrado y permisos concedidos.           | **Pendiente**: mensaje originado en cuenta autorizada, firma válida, entrada única, sugerencia, respuesta autorizada y callback de estado; repetir con pausa y toma humana. | **Pendiente**: recepción y respuesta desde fuera del equipo local en el teléfono operativo. | Referencias redactadas de mensaje/evento/salida, hora, SHA, captura de escritorio, estado confirmado por el proveedor y resultado de duplicado/desconexión.                  |
| Uber Eats | Aplicación autorizada para pedidos de restaurante, credenciales y entorno, local habilitado, webhook registrado y catálogo vinculado.               | **Pendiente**: pedido originado en el entorno concedido, ingreso automático con líneas/importes, aceptación o rechazo controlado, cancelación y recuperación.               | **Pendiente**: habilitación y prueba controlada del local operativo.                        | Referencias redactadas de evento/pedido/comando/borrador, importes originales frente a catálogo, aceptación comercial, confirmación humana y estado observado en plataforma. |
| PedidosYa | Acceso oficial y modalidad acordada, credenciales de middleware, secreto de webhook, remote ID, origen regional autorizado y callbacks disponibles. | **Pendiente**: despacho originado en plataforma, acuse, pedido automático, importe y modificadores, estados permitidos, cancelación y recuperación.                         | **Pendiente**: activación del local según modalidad concedida.                              | Referencias redactadas, modalidad directa/indirecta, estado de aceptación original, callbacks ejercitados, conciliación e identificación del borrador interno.               |

Antes de activar una fila, Boris registra quién concedió acceso, entorno/local autorizado, fecha, referencia de aprobación y alcance permitido. Si falta alguno, conservar **pendiente por acceso/activo** y mantener el canal deshabilitado. Las claves se almacenan exclusivamente en el backend mediante configuración privada; nunca en GitHub, capturas, evidencias o el escritorio.

## Verificación previa sin operaciones comerciales

Desde la raíz del repositorio, con Node y las dependencias instaladas:

```powershell
node apps/api/scripts/check-integrations.mjs
```

El comando lee las variables del proceso y carga `.env` de la raíz si existe, sin sobrescribir variables ya definidas. No imprime sus valores. Informa nombres de claves faltantes, banderas, entorno de marketplaces y si existen presupuestos de LLM dentro de los límites admitidos. Por defecto **no realiza ninguna solicitud de red**. Para examinar únicamente el entorno del proceso y omitir `.env`:

```powershell
node apps/api/scripts/check-integrations.mjs --no-env
```

`status: pending_external_validation`, `productionReady: false` y código de salida **2** significan que sigue faltando validación externa, incluso si toda la configuración está presente. Código **1** indica que la comprobación no pudo completarse o sus argumentos son inválidos. Este script no ofrece un resultado verde de activación real.

La comprobación explícita del backend es opcional y sólo consulta `GET /ready`:

```powershell
node apps/api/scripts/check-integrations.mjs --public-url https://api.su-dominio.cl
node apps/api/scripts/check-integrations.mjs --local-url http://127.0.0.1:3001
```

Usar el origen del backend propio. La opción pública exige HTTPS sin usuario, contraseña, ruta, query ni fragmento; rechaza IP privadas/locales y respuestas DNS que las incluyan, fija la IP comprobada y no sigue redirecciones. La opción local sólo admite loopback. No envía sesión del personal ni credenciales del proveedor. Una respuesta se limita a 64 KiB y la solicitud a 10 segundos. Un resultado `endpoint_ready` acredita conexión/esquema del backend, **no recepción o envío de un canal**. No se consultan `/channels/status` ni `/marketplaces/status`, porque requieren sesión; esas vistas se revisan desde el escritorio con el rol correspondiente.

## Secuencia de activación por canal

1. **Preparar el candidato.** Registrar SHA, huella del instalador y entorno; verificar migraciones, usuario de ejecución, administrador, catálogo real y respaldo con restauración aislada. Aplicar [operación del backend](OPERACION_CIERRE.md) y usar un dominio HTTPS estable accesible desde fuera del local.
2. **Completar accesos.** Elegir un único local/entorno autorizado; conservar separados sandbox y producción. Confirmar alcance con el proveedor antes de ejecutar casos que cambien estados. Para marketplaces, vincular todos los productos/modificadores; un producto desconocido debe conservarse en revisión sin un ticket parcial.
3. **Configurar en privado.** WhatsApp: `WHATSAPP_*`; Uber: `UBER_EATS_*`; PedidosYa: `PEDIDOSYA_*`. Registrar nombres de parámetros, nunca sus valores. `CHANNELS_WORKER_ENABLED` y `MARKETPLACES_WORKER_ENABLED` controlan trabajadores distintos. WhatsApp distingue recepción (`WHATSAPP_ENABLED`) de envío (`WHATSAPP_SEND_ENABLED`). Reiniciar el backend después de cambios de entorno.
4. **Ejecutar el preflight.** Resolver errores de nombres, banderas, entorno y URL. Comprobar HTTPS y `/ready`. Revisar las vistas de estado con una sesión autorizada. Mantener la evidencia real como pendiente hasta completar los casos siguientes.
5. **Validar WhatsApp.** Registrar/verificar el webhook mediante el proveedor; originar un mensaje de prueba en la cuenta autorizada; comprobar autenticación, inbox durable, conversación y sugerencia. Con envío habilitado para la prueba acordada, comprobar respuesta y callback. Ejercitar duplicado, mensaje no soportado, pausa, toma humana y recuperación sin duplicar la respuesta. Registrar lo observado en ambos extremos.
6. **Validar cada marketplace.** Originar el pedido desde la plataforma en el entorno autorizado, sin transcripción ni endpoint de simulación. Comprobar identidad/local, líneas, modificadores, descuentos/cargos y total original. Revisar importación automática, aceptación ante plataforma y confirmación humana por separado. Probar rechazo y cancelación sólo en pedidos controlados; verificar el estado en el proveedor. Repetir desconexión/reinicio, duplicados y producto desconocido.
7. **Conciliar y cerrar evidencia.** Ante `uncertain`, detener la acción y verificar el pedido en la plataforma. Un administrador abre **Ver operaciones externas → Conciliar resultado verificado**, registra estado, aplicación de la acción y evidencia, y confirma que comprobó el proveedor. Esta operación registra el resultado y no lo reenvía. No recrear una aceptación sólo por no recibir respuesta. Una cancelación externa permanece cancelada.
8. **Hacer el piloto y promover.** Ejecutar C2.6 con personal del local, muestra/período/línea base definidos y métricas con denominadores. Revisar defectos y regresiones afectadas. Conservar las filas pendientes cuando falten accesos, pruebas o evidencia; promover el candidato según el flujo `dev → test → main` con los controles del repositorio.

En el código actual, Uber `ready` permanece no soportado hasta acreditar la capacidad concedida. PedidosYa exige el callback de cada acción; un pedido de modalidad indirecta que ya llega aceptado no necesita una aceptación adicional. Los límites y contratos implementados se describen en [integraciones de marketplaces](INTEGRACIONES_MARKETPLACES.md).

La conciliación también está disponible con una sesión de **administrador** mediante `POST /marketplaces/commands/:id/reconcile`, donde `:id` identifica el comando incierto. El cuerpo requiere `expectedAttempt` (entero `attempts` del comando revisado), `acceptanceStatus` (`pending`, `accepted`, `rejected` o `cancelled`), `actionApplied` (booleano) y `evidence` (referencia de 10–1000 caracteres, sin secretos). La API comprueba coherencia y registra administrador/evidencia; no contacta al proveedor. Un reintento idéntico recupera la respuesta original sin duplicar auditoría ni actuar sobre un envío posterior. No colocar tokens de sesión ni comandos con credenciales en el acta.

## Regresión automatizada C2.5

`apps/api/integration/stage2-resilience.test.ts` usa PostgreSQL explícito de pruebas, HTTP loopback y transporte de proveedor simulado. Nunca sustituye `TEST_DATABASE_URL` por la base operativa. Requiere migraciones/identidad técnica inicial aplicadas en una base dedicada, sin datos del local, y elimina únicamente sus filas con identificadores únicos.

```powershell
pnpm --filter @copiloto/contracts build
# TEST_DATABASE_URL debe estar definido de forma privada para una base dedicada.
pnpm --filter @copiloto/api exec node --import tsx --test integration/stage2-resilience.test.ts
pnpm --filter @copiloto/api exec node --import tsx --test test/check-integrations.test.ts
```

Sin `TEST_DATABASE_URL`, la regresión de PostgreSQL queda omitida; una omisión no acredita aprobación. La suite requiere permiso de conexión loopback. El transporte sintético espera el deadline real de despacho de 8 segundos para comprobar que un proveedor detenido no bloquea la operación indefinidamente.

| Caso automatizado                                    | Resultado que debe acreditarse                                                                                                         |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Commit del inbox y pérdida del ACK HTTP              | Evento persistido antes de destruir la respuesta; repetición conserva un evento y crea un borrador único tras reinicio.                |
| Reinicio con lease de procesamiento vencido          | Nuevo token de procesamiento, recuperación única y estado completado sin otro ticket.                                                  |
| Cancelación antes de detalle/estado posterior        | Tombstone durable, sin resurrección del pedido ni aceptación posterior.                                                                |
| Caída en `sending` y reinicio del worker             | Pasa a `uncertain`, no se reenvía automáticamente ni al despachar de nuevo; conciliación sólo de administrador con auditoría.          |
| JWT vencido o con vigencia futura                    | HTTP 401 y ningún evento persistido; control con JWT vigente distingue rechazo de autenticación de payload inválido.                   |
| Proveedor sintético detenido tras iniciar aceptación | Abort por deadline, resultado incierto durable, sin reenvío tras reinicio y sin resurrección por conciliación tardía tras cancelación. |

Estas pruebas acreditan recuperación técnica con fixtures. Las fallas controladas del entorno real del proveedor, la observación de alertas en el escritorio y la conciliación operativa permanecen pendientes hasta adjuntar evidencia externa.

## Plantilla de acta por ejecución real

Crear un registro por canal y entorno, sin secretos ni datos personales:

| Campo                                                                 | Valor por completar |
| --------------------------------------------------------------------- | ------------------- |
| Fecha, hora y responsable                                             | Pendiente — Boris   |
| Canal, entorno y local redactado                                      | Pendiente           |
| SHA del backend/escritorio, versión y huella del paquete              | Pendiente           |
| Referencia de autorización y capacidades concedidas                   | Pendiente           |
| Caso y resultado esperado                                             | Pendiente           |
| Evento/pedido/comando/conversación con identificadores redactados     | Pendiente           |
| Estado observado en proveedor y estado interno                        | Pendiente           |
| Líneas/importes originales y revisión de diferencias                  | Pendiente           |
| Capturas y comprobante redactados                                     | Pendiente           |
| Duplicados, caída/reinicio, conciliación y responsable de la revisión | Pendiente           |
| Resultado: aprobado/fallido/bloqueado; defecto y siguiente acción     | Pendiente           |

No copiar payloads reales completos, números de teléfono, domicilios, claves, tokens ni cabeceras de autenticación al repositorio. Guardar sólo evidencia redactada y conservar el original autorizado en el almacenamiento privado del proyecto.
