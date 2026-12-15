# Avance de Boris: API, PostgreSQL y verificación

Actualización: 27 de octubre de 2026. Rama de trabajo: `feature/db-orders`.

Este registro relaciona la implementación con las tareas del plan y sus evidencias. A05-A06 cuentan con verificación local de esta ampliación; la aprobación y promoción del módulo requieren revisión del equipo.

## Relación con el plan

| Tarea | Avance | Evidencia o condición de cierre |
|---|---|---|
| A01 — contratos, estados y estructura | Implementada. Workspace, contratos compartidos y rutas documentadas. | `packages/contracts/`, [contrato de API](../API_BORIS.md) y estructura del repositorio. |
| A02 — migración y semilla | Implementada. Migraciones versionadas y catálogo ficticio; usuarios mediante CLI. | Migraciones con checksum, bloqueo del migrador y transacciones. Nuevos cambios de esquema se agregan en otra migración. |
| A03 — catálogo, borradores y permisos | Implementada. Login, roles, catálogo, disponibilidad y edición de borradores. | Rutas y pruebas de permisos; cálculo de precios en el servidor. |
| A04 — confirmación, idempotencia e historial | Implementada. Confirmación humana transaccional y control de versiones. | Pruebas existentes de reintentos, concurrencia, agotados, cambio de precios y estados. |
| A05 — entradas manuales e instrumentación | Implementada y verificada: vínculo opcional con conversación y respuesta útil auditada, período y cobertura. | Pruebas nuevas de medición, precisión temporal, fechas y relaciones de canal aprobadas. Los KPIs de negocio requieren el piloto. |
| A06 — integridad y recuperación | Verificada: concurrencia y recuperación reproducible con API real, dos bases aisladas y comparación de once tablas. | Reporte `status: passed`, cuatro controles aprobados y limpieza de ambas bases sin fallos. |
| A07 — documentación y entrega | Guías preparadas; cierre condicionado a revisión y promoción. | CI de la revisión final, revisión cruzada y PR hacia `dev`, `test` y `main`; etiqueta solo al aprobar la entrega del equipo. |

## Ampliación de A05

La migración `003_traceability.sql`, aplicada en desarrollo y pruebas, conserva `001_initial.sql` y `002_business.sql`. Permite vínculo opcional entre pedido y conversación y trazabilidad de respuesta útil. El vínculo respeta el canal de ambos registros; un pedido manual o importado puede existir sin conversación asociada.

La operación de medición disponible es:

```text
POST /conversations/:id/messages/:messageId/useful-response
{ "responseMessageId": "<UUID del mensaje saliente>" }
```

La consulta debe ser entrante y la respuesta debe ser saliente, pertenecer a la misma conversación y ser posterior a la consulta. La operación registra quién evaluó la respuesta. Repetir la misma asociación devuelve el resultado existente; asociar otra respuesta al mismo mensaje produce conflicto. La respuesta conserva el DTO del mensaje y agrega `firstUsefulResponseAt` y `usefulResponse: { messageId, markedBy, markedAt }`. Una etiqueta de respuesta útil exige revisión de contenido: un saludo no constituye por sí solo una respuesta que resuelve la consulta.

El intervalo medido termina en `received_at` del mensaje saliente registrado en el backend, no en el momento de etiquetarlo. Por ello, representa tiempo entre registros locales. No certifica recepción por el cliente, entrega de WhatsApp ni latencia completa del proveedor externo.

`GET /metrics` incorpora filtros opcionales `from` y `to` en formato ISO con zona explícita (`Z` o un desplazamiento como `-03:00`), con ventana `[from,to)`: incluye el límite inicial y excluye el final. Los pedidos se seleccionan por `created_at`; los mensajes, por `received_at`. Sin filtros conserva el histórico completo. Se preservan los campos existentes y se agrega `timingSource: "local_message_receipt"`, `inboundQueries`, `unmeasuredQueries` y `measurementCoveragePercent` para identificar origen y cobertura. Una muestra sin evaluar no se transforma en un éxito ni en un fracaso automático.

La resolución automática de consultas frecuentes, reducción de errores, ahorro de tiempo, costos y ROI requieren clasificación, línea base y datos del piloto. Los contadores de pedidos y mensajes no reemplazan esa evaluación.

## Ampliación de A06

Comandos comprobados desde la raíz:

| Comando | Alcance | Evidencia |
|---|---|---|
| `pnpm db:backup` | Crear un respaldo de la base configurada y un manifiesto SHA-256. | Archivos en `tmp/backups/`, con integridad verificable; no se incluyen en Git. |
| `pnpm verify:recovery` | Crear dos bases aisladas, ejecutar una fixture por API, reiniciar el proceso, respaldar y restaurar. | Reporte en `tmp/recovery/` que compare los datos y operaciones antes y después. |

El verificador debe comprobar pedido, líneas, historial, usuarios/sesiones, conversaciones, mensajes, evaluación y registro idempotente que correspondan a su fixture. La limpieza se limita a las bases temporales creadas por esa ejecución. No reutiliza ni elimina una base de trabajo como destino de restauración.

`db:backup` utiliza `DATABASE_URL`, cargada desde el entorno o `.env`. `verify:recovery` exige `TEST_DATABASE_URL` explícita para la conexión administrativa al entorno de pruebas, con permisos de creación de bases. `RECOVERY_POSTGRES_CONTAINER` es opcional: si se omite se descubre el servicio PostgreSQL de Docker Compose; en CI se indica el ID del contenedor de servicio. Nunca usar la conexión de un local en operación para este ensayo.

El checksum demuestra integridad del archivo; la restauración y comparación demuestran que puede recuperarse el conjunto probado. Ninguna de esas verificaciones acredita por sí sola una política de respaldo productivo, retención o recuperación ante todos los fallos.

**Estado local:** ambos comandos aprobaron. El reporte de recuperación incluye `httpWorkflow`, `restartPersistsSessionOrderMessagesAndHistory`, `backupArtifactChecksumVerified`, `restoreMatchesEveryTable` y `restoredApiAcceptsSessionLoginOrderAndReplay` en `true`; la limpieza eliminó únicamente las dos bases propias y no registró fallos. La restauración usa el archivo copiado al equipo, valida tamaño/SHA-256 contra el manifiesto y verifica de nuevo la copia que se entrega a `pg_restore`. CI ejecuta el mismo ensayo y guarda reportes y manifiestos JSON como evidencia; los dumps permanecen excluidos.

## Evidencia previa

La verificación anterior del módulo se documenta en [PostgreSQL de Boris](../POSTGRESQL_BORIS.md): tipos, pruebas unitarias, compilación e integración de las migraciones `001` y `002`. Incluyó restauración manual con dos migraciones y diez productos ficticios, pero no constituyó todavía la verificación automatizada de una comanda completa después de reinicio/restauración.

Referencia del trabajo: [PR #1](https://github.com/BorBP/copiloto-digital/pull/1). La [ejecución CI previa 40574408303](https://github.com/BorBP/copiloto-digital/actions/runs/40574408303) corresponde al avance anterior. Para esta ampliación, consultar el check `quality` del commit actual del PR y sus [ejecuciones de CI](https://github.com/BorBP/copiloto-digital/actions/workflows/ci.yml). Una ejecución previa no valida código posterior. En cada ejecución nueva se adjuntan reportes de recuperación y manifiestos, sin los archivos de datos.

| Comprobación nueva | Resultado |
|---|---|
| Tipos, pruebas unitarias y compilación tras A05-A06 | Aprobados; 47 pruebas unitarias. |
| Integración de vínculo pedido/conversación y evaluación | 30 casos aprobados. El ejecutor cuenta además dos contenedores de subpruebas: 32. |
| Reinicio del proceso API y persistencia de la fixture | Aprobado por HTTP real; sesión, pedido, líneas, mensajes, evaluación, historial e idempotencia conservados. |
| Respaldo con SHA-256 y restauración en base aislada | Aprobado: cantidades y hashes iguales en once tablas; API restaurada admite la sesión original y un nuevo login. |
| CI remoto de cada revisión | Consultar check `quality` y artefacto de recuperación asociados al commit actual del PR #1. |

La [evidencia resumida de recuperación](../evidencias/recuperacion-boris.json) queda versionada: fixture sintética, cinco comprobaciones, conteos/hashes de once tablas, verificación del archivo exportado y limpieza de las dos bases propias. No contiene credenciales, tokens, filas de negocio ni dumps. El reporte completo local está identificado dentro del resumen.

## Compatibilidad revisada con escritorio

Se comparó el código de `feature/db-orders` en `95c2d90` con `origin/feature/desktop-kitchen` en `d0ed46f`, que incorpora esa base de Boris. Coinciden los endpoints utilizados, DTOs `camelCase`, sesión Bearer, versiones, claves de idempotencia, catálogo, estados, roles y paginación. El escritorio solicita páginas de hasta 100 y aplica las restricciones de cocina compatibles con el backend. No se detectó un bloqueo contractual en esa revisión de código.

La conexión de la interfaz corresponde al avance de Fabián. Esta revisión de compatibilidad no equivale a incorporar su rama a la de Boris ni a aprobar o integrar cambios en `dev`, `test` o `main`. Los campos opcionales nuevos y las nuevas rutas deben conservar el comportamiento anterior del escritorio.

## Dependencias del equipo

- Revisión cruzada de migraciones, contratos, permisos y evidencia antes de promover el módulo.
- Fabián mantiene la interfaz, pruebas de uso y paquete Windows. La ampliación de Boris no incorpora nuevas pantallas.
- Sebastián mantiene adaptadores y LLM, y debe respetar pausa/toma humana; registrar una salida en base de datos no acredita envío al proveedor.
- El piloto debe acordar qué consultas son frecuentes, qué respuesta fue útil y cómo comparar jornadas y costos.
- La entrega y etiqueta requieren validar el conjunto del equipo y cerrar fallos críticos, según el [plan de trabajo](PLAN_TRABAJO_COPILOTO_DIGITAL.md).
