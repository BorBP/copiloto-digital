# Conectores de Uber Eats y PedidosYa

Implementación del tramo 1, 2 de noviembre de 2026. Las rutas guardan eventos de proveedor y el dominio de marketplaces gestiona su procesamiento, mapeo, borradores y comandos externos. Configuración no equivale a activación o entrega real comprobada. Los conectores nuevos requieren todavía la campaña con cuentas/locales concedidos por cada proveedor.

## Entrada y transporte

| Canal              | Entrada del backend                                                                    | Comprobación                                                                             |
| ------------------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Uber Eats          | `POST /webhooks/uber-eats`                                                             | Firma SHA-256 de bytes originales con secreto de aplicación y local esperado del evento. |
| PedidosYa          | `POST /webhooks/pedidosya/order/:remoteId`                                             | JWT HS512, secreto de entorno, claim `service=middleware` y local remoto esperado.       |
| PedidosYa: estados | `PUT /webhooks/pedidosya/remoteId/:remoteId/remoteOrder/:remoteOrderId/posOrderStatus` | La misma autenticación; identificador del pedido devuelto durante el acuse.              |

Las URLs base se registran con el proveedor para que sus rutas POS lleguen a estas rutas. Las respuestas de acuse se producen después de guardar el evento; no aceptan comercialmente ni confirman la cocina. PedidosYa recibe `remoteResponse.remoteOrderId` para correlacionar estados posteriores.

Los tipos privados de transporte se encuentran en `apps/api/src/marketplaces/providers.ts`; la configuración en `config.ts`. Se conservan por separado moneda, escala e importes de cada plataforma. CLP utiliza escala 1; USD/EUR escala 100. Los importes decimales de PedidosYa se convierten exactamente, rechazando redondeos o fracciones incompatibles. El total de Uber corresponde a su campo financiero de proveedor y no debe interpretarse automáticamente como el cobro total de la tarjeta del cliente.

Los modificadores, ingredientes retirados e instrucciones se conservan para revisión. La dirección puede faltar legítimamente en pedidos entregados por el repartidor de la plataforma; no se inventa una dirección. Los datos originales de precios/descuentos permanecen en el snapshot privado. Campos adicionales del proveedor se toleran según los contratos; los campos imprescindibles incompatibles generan error visible y no una importación parcial silenciosa.

## Configuración del backend

Todas las opciones están desactivadas por defecto. No colocar secretos en el escritorio, variables `VITE_*`, fixtures ni Git. La tabla enumera nombres y finalidad; los valores reales se entregan mediante el entorno privado del backend.

| Variable                                         | Finalidad                                                                                                                                                   |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UBER_EATS_ENABLED`                              | Habilita la recepción/transporte de Uber al establecer `true`.                                                                                              |
| `UBER_EATS_ENVIRONMENT`                          | `sandbox` por defecto o `production` explícito.                                                                                                             |
| `UBER_EATS_CLIENT_ID`, `UBER_EATS_CLIENT_SECRET` | Credenciales de aplicación. El secreto también verifica las notificaciones.                                                                                 |
| `UBER_EATS_STORE_ID`                             | Local autorizado que admite este despliegue de un solo local.                                                                                               |
| `PEDIDOSYA_ENABLED`                              | Habilita PedidosYa al establecer `true`.                                                                                                                    |
| `PEDIDOSYA_API_ORIGIN`                           | Origen HTTPS oficial concedido. Por defecto `https://integration-middleware.stg.restaurant-partners.com`; producción se configura tras confirmar su región. |
| `PEDIDOSYA_USERNAME`, `PEDIDOSYA_PASSWORD`       | Credenciales de POS Middleware para obtener token.                                                                                                          |
| `PEDIDOSYA_WEBHOOK_SECRET`                       | Secreto específico del entorno que verifica el JWT HS512 entrante.                                                                                          |
| `PEDIDOSYA_REMOTE_ID`                            | Identidad del local en nuestro POS.                                                                                                                         |
| `PEDIDOSYA_CURRENCY`                             | Moneda del contrato/local; por defecto `CLP`. No se deduce del símbolo.                                                                                     |

El worker general se habilita con `MARKETPLACES_WORKER_ENABLED=true` y permanece separado de las opciones de cada proveedor. Para producción deben registrarse backend HTTPS, local y permisos; no basta copiar credenciales. El alta/vinculación de la aplicación de Uber se realiza con el programa oficial; este conector no sustituye ese proceso.

## Operación del dominio

Atención/admin consulta `GET /marketplaces/orders` y `/marketplaces/events`; ambos admiten `limit/offset`. Los DTOs nunca incluyen callbacks, tokens ni el payload privado completo. Administración vincula SKU mediante `GET/POST /marketplaces/mappings`: canal, entorno, local, `externalProductId`, `kind`, `productId` o `asNote`, y `expectedVersion` para editar. Tras resolver un vínculo, `POST /marketplaces/orders/:id/import {}` intenta generar el borrador. Una línea desconocida impide importar una comanda parcial; el snapshot conserva toda la información recibida.

`POST /marketplaces/orders/:id/commands` recibe `{action,idempotencyKey,reason?}`; `GET` en la misma ruta muestra sus estados. `POST /marketplaces/commands/:id/dispatch {}` ejecuta una solicitud pendiente/fallida con guardia final de entorno, local, estado externo e interno. La UI ofrece estas operaciones. Una operación incierta nunca se reenvía a ciegas.

Para conciliar un resultado incierto, un administrador comprueba primero la plataforma y llama `POST /marketplaces/commands/:id/reconcile` con `{acceptanceStatus,actionApplied,evidence}`. El estado admite `pending`, `accepted`, `rejected` o `cancelled`; `actionApplied` es booleano y `evidence` registra de 10 a 1000 caracteres de referencia sin secretos. Quedan usuario y evidencia en auditoría; esta acción no llama al proveedor. No se puede resucitar una cancelación externa.

Los pedidos importados exigen aceptación comercial comprobada y `externalReviewAcknowledged:true` al confirmar `/orders/:id/confirm`. El importe externo se muestra separado de la valoración interna. Las cancelaciones/cambios externos bloquean el avance de cocina hasta revisión; marcar un estado interno no acredita cambio externo.

## Comandos externos y límites comprobados

Uber obtiene un token de aplicación y consulta `GET /v2/eats/order/{id}` en el host fijo de su entorno. No sigue `resource_href` recibido para evitar solicitudes arbitrarias. Aceptación/rechazo usan los endpoints oficiales `accept_pos_order` y `deny_pos_order`, sus cuerpos diferentes y respuesta 204. **La acción `ready` de Uber queda explícitamente no soportada** hasta verificar la capacidad aplicable del contrato; no se inventó un endpoint. Denegar desde POS no demuestra por sí solo cancelación definitiva de toda operación del proveedor.

PedidosYa obtiene token mediante `/v2/login`. Aceptar/rechazar sólo está permitido si el pedido incluye su callback correspondiente. En integración indirecta puede llegar ya aceptado; no se debe enviar aceptación adicional. La acción de preparado exige `orderPreparedUrl`. El transporte valida que cada callback tenga el mismo origen oficial configurado y la ruta exacta del pedido, sin credenciales, query ni fragmentos. El tiempo de aceptación se conserva del pedido y necesita revisión operativa si falta.

No hay reintentos HTTP internos de operaciones comerciales. Una caída de red, 5xx o respuesta de éxito incompatible deja resultado incierto para conciliación. Una respuesta 4xx autenticada/rechazada se distingue de esa incertidumbre. Los errores no repiten secretos, payloads ni el texto del proveedor. Los tokens se reutilizan hasta su vencimiento y no se escriben en disco.

Un callback PedidosYa sin hora conserva un marcador temporal explícito `1970-01-01T00:00:00.000Z`; el dato no acredita antigüedad ni orden de entrega. La recepción local se registra independientemente. El mismo tratamiento aplica a `placed_at` ausente de Uber, con `placedAtPresent=false`. Las cancelaciones deben aplicarse conservadoramente y no revivirse por un evento tardío.

El contrato inicial limita identificadores a 200 caracteres, órdenes a 100 líneas y cada nivel a 100 modificadores; anidamiento máximo 5. Órdenes fuera de los límites o monedas no soportadas requieren revisión, no truncado. El catálogo y los identificadores concedidos deben validarse con datos reales del local.

## Pruebas y fuentes

`apps/api/test/marketplace-providers.test.ts` verifica firmas/JWT, identidades, dinero, modificadores, alergias, configuración desactivada, hosts/callbacks permitidos, cache de token, cuerpos de comandos, respuestas inciertas y límite de lectura. Utiliza `fetch` controlado y los fixtures sintéticos de `tests/marketplaces/`; no contacta a los proveedores.

```powershell
pnpm --filter @copiloto/contracts build
pnpm --filter @copiloto/api exec node --import tsx --test test/marketplace-providers.test.ts
```

Fuentes oficiales consultadas: [Uber: autenticación](https://developer.uber.com/docs/eats/guides/authentication), [notificación de pedido](https://developer.uber.com/docs/eats/references/api/webhooks.orders-notification), [detalle y dinero](https://developer.uber.com/docs/eats/references/api/v2/get-eats-order-orderid), [aceptación](https://developer.uber.com/docs/eats/references/api/v1/post-eats-order-orderid-acceptposorder), [rechazo](https://developer.uber.com/docs/eats/references/api/v1/post-eats-order-orderid-denyposorder), [PedidosYa: POS de restaurantes](https://integrar.pedidosya.com/es/documentation/), [Plugin OpenAPI](https://integration-middleware.stg.restaurant-partners.com/apidocs/pluginApi.yaml), [pedido POS](https://integration-middleware.stg.restaurant-partners.com/apidocs/pluginOrder.yaml) y [Middleware OpenAPI](https://integration-middleware.stg.restaurant-partners.com/apidocs/middlewareExternalApi.yaml).

Pendiente de validación externa: credenciales, entornos y locales reales; activación; permisos concedidos; adecuación del catálogo y horarios; E2E de aceptación/cancelación y operación. El material de pruebas actual acredita comportamiento de adaptadores y dominio, no una conexión de producción.
