# ADR-001: Patrón outbox en tres fases e idempotencia transaccional en PostgreSQL 18

**Estado**: aceptado  
**Fecha**: 2026-12-15  
**Autores**: Boris Baier (`@BorBP`)

## Contexto

Copiloto Digital coordina mutaciones locales (creación de borradores, confirmación de pedidos y transiciones de cocina) junto con integraciones hacia terceros (mensajería por canales y plataformas de reparto). Estas operaciones comparten tres riesgos concretos:

1. **Reintentos de red en el escritorio**: una pérdida de conexión o un cierre inesperado en Electron deja al operador sin respuesta del servidor; si el cliente reintenta generando un nuevo identificador, duplica el pedido o la transición.
2. **Contención de conexiones y bloqueos en PostgreSQL**: ejecutar llamadas HTTP externas dentro de una transacción SQL mantiene ocupada una conexión del pool (`max: env.dbPoolMax`, `connectionTimeoutMillis: 3000`) y retiene locks `FOR UPDATE` sobre `orders` o conversaciones mientras responde un proveedor remoto.
3. **Respuestas ambiguas en llamadas externas**: si vence el timeout HTTP o se interrumpe la respuesta tras despachar una orden hacia Uber Eats, PedidosYa o WhatsApp, reenviar de forma automática puede duplicar aceptaciones o mensajes en el proveedor.

Además, el sistema exige un límite explícito de negocio: todo pedido requiere confirmación humana previa antes de pasar a cocina y los importes del catálogo local no se mezclan con el snapshot financiero del proveedor.

## Decisión

Se adopta un esquema de dos mecanismos complementarios sobre PostgreSQL 18: idempotencia transaccional con huella de petición para comandos internos, y un patrón outbox desacoplado en tres fases para entradas y salidas externas.

### 1. Idempotencia transaccional de comandos (`api_operations` y `WriteQueue`)

- Cada mutación de negocio (`createOrder`, `confirmOrder`, `transitionOrder` en `apps/api/src/orders.ts`) pasa por `command()` en `apps/api/src/database.ts`.
- Dentro de `transaction()` (`SET LOCAL lock_timeout = '5s'`, `SET LOCAL statement_timeout = '10s'`), el servidor adquiere `pg_advisory_xact_lock(hashtext(actor.id), hashtext(idempotencyKey))` para serializar reintentos concurrentes del mismo usuario y clave.
- `fingerprint()` ordena las claves del cuerpo en JSON canónico y calcula SHA-256 (`request_hash`). Al consultar `api_operations` (clave primaria `(actor_id, idempotency_key)`):
  - Si ya existe registro con distinta operación o distinto `request_hash`, la API responde `409 IDEMPOTENCY_CONFLICT`.
  - Si coinciden, devuelve la respuesta persistida en `response` (`replayed: true`) sin repetir mutaciones ni historial.
  - Si es nueva, ejecuta la lógica de dominio e inserta el registro en `api_operations` dentro del mismo `COMMIT`.
- Las mutaciones de pedidos también combinan esta clave con control de versión optimista (`expectedVersion` en `orders.version`) y bloqueo pesimista `FOR UPDATE` en `lockOrder()`.
- En el escritorio (`apps/desktop/src/api.ts` y `recovery.ts`), `WriteQueue` y `pendingStore` persisten en `localStorage` (`copiloto.pending.v1:<origen>:<usuario>`) la operación validada con su `idempotencyKey` UUID antes de disparar `fetch`. Ante fallo de red o reinicio, la aplicación bloquea nuevos envíos y reintenta la misma petición hasta recibir confirmación del servidor.

### 2. Outbox en tres fases para canales y plataformas

Tanto `MarketplaceService.dispatch` (`apps/api/src/marketplaces/service.ts`) como `ChannelService.dispatch` (`apps/api/src/channels/service.ts`) separan el estado en PostgreSQL del transporte HTTP:

1. **Fase 1 (transacción breve de reclamo)**: valida invariantes (`assertEnvironment()`, `gate()`, `catalog_hash`, `automation_epoch` y `settings_version`) adquiriendo locks en orden fijo (`orders -> marketplace_orders -> marketplace_commands` o `app_settings -> conversations -> outbound_messages`), cambia la fila a `status = 'sending'`, incrementa `attempts` y cierra la transacción liberando conexión y bloqueos.
2. **Fase 2 (despacho HTTP sin conexión a PostgreSQL)**: envía la solicitud al proveedor fuera de toda transacción con timeout acotado (`AbortSignal.timeout(8000)` en plataformas y `10000 ms` en canales), pasando la clave de operación (`operation_key` o identidad del comando).
3. **Fase 3 (transacción breve de cierre)**: vuelve a bloquear la fila verificando `status = 'sending'` y coincidencia exacta de `attempts`. Si el proveedor confirma, persiste `sent` (o `simulated`) y la auditoría correspondiente; si ocurre un fallo ambiguo (`DELIVERY_UNCERTAIN`, timeout o caída recuperada por `MarketplaceService.tick()` tras 45 s en `'sending'`), pasa a `status = 'uncertain'` y bloquea reintentos automáticos.

Las operaciones marcadas como `uncertain` en plataformas solo se resuelven mediante conciliación humana explícita en `MarketplaceService.reconcile()`, cuyo resultado queda registrado por `(command_id, attempt)` en `marketplace_reconciliations` (`db/migrations/007_marketplace_reconciliation.sql`).

## Alternativas consideradas

| Opción                                                          | Ventajas                                                        | Desventajas                                                                                                             | Motivo de descarte                                                                                      |
| --------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Llamada HTTP síncrona dentro de la transacción SQL              | Menor cantidad de estados intermedios en código                 | Mantiene conexiones y row locks bloqueados durante timeouts externos; favorece deadlocks y agotamiento del pool         | Incompatible con `lock_timeout = 5s` y `statement_timeout = 10s`                                        |
| Reintento automático ante cualquier error de red en proveedores | Recuperación sin intervención humana en fallos previos al envío | Si el proveedor procesó la primera petición y se perdió el ACK, el reintento duplica aceptaciones o mensajes al cliente | Riesgo operativo directo en pedidos reales                                                              |
| Cola externa separada (Redis / RabbitMQ)                        | Desacoplamiento nativo de workers y colas                       | Agrega infraestructura, falla la atomicidad sin CDC/outbox local y complica la operación en el local                    | Complejidad innecesaria frente al volumen de un local y al requisito de consistencia ACID en PostgreSQL |

## Consecuencias

### Positivas

- Los reintentos de escritorio por fallos de red o reinicios reproducen la respuesta original sin duplicar pedidos ni saltarse validaciones de versión.
- Las demoras o caídas de terceros nunca retienen conexiones ni bloquean la lectura del tablero de cocina.
- Cada estado ambiguo queda aislado (`uncertain`) con trazabilidad en `marketplace_audit`, `marketplace_reconciliations` y `outbound_messages`.

### Negativas

- Aumenta el número de estados visibles para atención y administración (`pending`, `sending`, `uncertain`, `failed`, `sent`).
- Cuando un despacho externo queda en `uncertain`, un operador o administrador debe verificar el estado en la plataforma antes de conciliar.

### Mitigaciones

- La interfaz de escritorio (`apps/desktop/src/workspace.tsx`) muestra avisos dedicados cuando `WriteQueue` conserva una operación pendiente o cuando un comando externo exige conciliación, impidiendo generar una segunda orden en paralelo.
- El catálogo de índices (`db/migrations/010_performance_indexes.sql`) cubre las consultas de cola y auditoría (`marketplace_commands_order_created_at_desc`, `outbound_messages_conversation_created_at_desc_id`, `api_operations_created_at`) para evitar degradación al crecer el historial.
