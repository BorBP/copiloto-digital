# API de negocio para el equipo

Este contrato describe el módulo de backend y PostgreSQL asignado a Boris. Sirve como referencia de integración para Fabián y Sebastián. La disponibilidad de cada función debe confirmarse con las pruebas de la versión que se está ejecutando y con `/ready`.

Las peticiones y respuestas de negocio usan JSON y nombres `camelCase`. Los listados devuelven arrays directos y los detalles devuelven el objeto directamente. Los ejemplos usan identificadores ficticios: sustituirlos por los devueltos por el backend. No son credenciales ni pedidos de un proveedor real.

## Arranque y autenticación

Configurar el backend y PostgreSQL siguiendo la [guía de instalación](INSTALACION.md). Aplicar las migraciones antes de crear usuarios. La CLI requiere `DATABASE_URL` y las variables `COPILOTO_USERNAME`, `COPILOTO_DISPLAY_NAME`, `COPILOTO_ROLE` y `COPILOTO_PASSWORD`; no crea contraseñas predeterminadas.

Ejemplo desde PowerShell 7 en la raíz del proyecto; introducir una contraseña nueva de 12 a 128 caracteres cuando se solicite:

```powershell
$env:COPILOTO_USERNAME = Read-Host "Usuario"
$env:COPILOTO_DISPLAY_NAME = Read-Host "Nombre visible"
$env:COPILOTO_ROLE = Read-Host "Rol: admin, atencion o cocina"
try {
  $env:COPILOTO_PASSWORD = Read-Host "Contraseña de 12 a 128 caracteres" -MaskInput
  pnpm user:create
} finally {
  Remove-Item Env:COPILOTO_PASSWORD -ErrorAction SilentlyContinue
}
```

La contraseña no se escribe como literal en el comando ni se guarda en Git. El proceso recibe la variable únicamente para crear el usuario y almacena su hash. El nombre visible acepta de 1 a 120 caracteres.

| Ruta                | Autorización | Comportamiento                                                                                                       |
| ------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------- |
| `GET /health`       | Pública      | Comprueba que el proceso responde. No acredita conexión de base de datos.                                            |
| `GET /ready`        | Pública      | Comprueba conexión, conjunto de migraciones/checksums y configuración inicial; un esquema incompatible devuelve 503. |
| `POST /auth/login`  | Pública      | Recibe `username` y `password`; devuelve sesión.                                                                     |
| `POST /auth/logout` | Bearer       | Invalida la sesión actual; respuesta `204` sin cuerpo.                                                               |
| `GET /auth/me`      | Bearer       | Devuelve la identidad autenticada.                                                                                   |

El nombre de usuario se recorta y convierte a minúsculas; acepta de 3 a 64 caracteres entre letras ASCII, números, `_`, `.` y `-`. La creación y verificación de contraseñas exige de 12 a 128 caracteres; sus espacios se conservan. El esquema de entrada de login acepta de 1 a 128 para validar la petición, pero una contraseña de menos de 12 nunca autentica correctamente. La sesión expira a las 8 horas.

Respuesta de login:

```json
{
  "token": "<token de la sesión>",
  "expiresAt": "<fecha ISO de expiración>",
  "user": {
    "id": "<UUID>",
    "username": "<usuario>",
    "displayName": "<nombre visible>",
    "role": "atencion"
  }
}
```

Enviar el token en las rutas protegidas como `Authorization: Bearer <token>`. El escritorio no debe registrar tokens en la consola ni incluirlos en capturas o commits. Ante `401`, volver a iniciar sesión. No confundir ese caso con `403`, que indica que la sesión no tiene permiso para la acción solicitada.

## Roles

| Rol        | Alcance                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `admin`    | Todas las rutas de negocio, incluida creación de productos y mantenimiento de sus nombres y precios.                            |
| `atencion` | Pedidos, conversaciones y mensajes, disponibilidad de productos, control del asistente y métricas.                              |
| `cocina`   | Catálogo y disponibilidad; consulta de pedidos en confirmado/preparando/listo/entregado; avance permitido a preparando o listo. |

La API controla permisos en servidor. Ocultar un botón en la interfaz no reemplaza ese control. El rol cocina no puede confirmar pedidos ni cambiar precios.

## Catálogo y disponibilidad

| Ruta                               | Roles    | Cuerpo o resultado                                                                         |
| ---------------------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `GET /products`                    | Los tres | Array de productos.                                                                        |
| `POST /products`                   | `admin`  | Crear producto con `sku`, `name`, `priceClp` y `available` opcional, por defecto `true`.   |
| `PATCH /products/:id`              | `admin`  | Editar `name` y/o `priceClp` con `expectedVersion`; requiere al menos uno de esos cambios. |
| `PATCH /products/:id/availability` | Los tres | Cambiar disponibilidad con `available` y `expectedVersion`.                                |

Un producto expone `id`, `sku`, `name`, `priceClp`, `available`, `version` y `updatedAt`. El precio es un entero no negativo en CLP. La interfaz debe reutilizar el identificador del producto y no construir IDs a partir de su nombre.

Para modificar nombre o precio, la persona administradora utiliza `PATCH /products/:id`. `name`, si se envía, debe tener de 1 a 200 caracteres después de recortar espacios. `priceClp`, si se envía, es un entero entre 0 y 2.147.483.647. Se puede modificar uno o ambos campos, pero `expectedVersion` solo no constituye una edición válida. Esta ruta no admite cambios de `sku` ni `available`; la disponibilidad se modifica en su ruta específica.

Ejemplo de cambio de precio:

```json
{
  "expectedVersion": 2,
  "priceClp": 3900
}
```

Los borradores conservan el precio de cada línea al crearse o editarse. Si el catálogo cambia después, la confirmación devuelve `409 PRICE_CHANGED` hasta editar el borrador, recalcular y revisar el resumen actualizado. La interfaz no debe sustituir los precios del resumen silenciosamente antes de la aprobación humana.

Ejemplo para marcar agotado:

```json
{
  "available": false,
  "expectedVersion": 1
}
```

`expectedVersion` es la última versión leída del objeto, un entero positivo. Si otra persona lo modificó, el servidor responde `409`; volver a consultar el producto y mostrar su estado actual antes de intentar otra acción. La disponibilidad es un interruptor operativo, no un inventario por ingredientes.

## Crear y editar borradores

| Ruta                      | Roles                  | Comportamiento                                                                     |
| ------------------------- | ---------------------- | ---------------------------------------------------------------------------------- |
| `GET /orders`             | Según rol              | Lista de pedidos accesibles; cocina solo ve los estados permitidos.                |
| `GET /orders/:id`         | Según rol              | Detalle accesible de un pedido.                                                    |
| `POST /orders`            | `admin`, `atencion`    | Crea un borrador (`201`) o devuelve el resultado guardado de un reintento (`200`). |
| `PATCH /orders/:id`       | `admin`, `atencion`    | Edita un borrador/revisión usando su versión actual.                               |
| `GET /orders/:id/history` | Según acceso al pedido | Historial de estados y responsables.                                               |

El listado admite `status`, `limit` y `offset`; por defecto devuelve hasta 50 pedidos, admite `limit` de 1 a 100 y `offset` de 0 a 1.000.000. Ordena por creación descendente. Por ejemplo: `/orders?status=confirmado&limit=50&offset=0`. El detalle incluye `totalClp`, `version`, `confirmedBy` y las marcas de tiempo del flujo. Cada línea contiene `productId`, `productName`, `unitPriceClp`, `quantity` y `notes`; el precio histórico de línea se llama `unitPriceClp`.

Crear pedido:

```json
{
  "channel": "manual",
  "externalOrderId": "PEDIDO-DEMO-001",
  "idempotencyKey": "61a5e40f-ddf8-40e8-9c18-1687a3c5d390",
  "deliveryMode": "retiro",
  "items": [
    {
      "productId": "ba69144f-d94a-4dab-ae50-c5eaebfc5d88",
      "quantity": 2,
      "notes": "Solicitar revisión del ingrediente especial"
    }
  ],
  "notes": "Cliente retira en local"
}
```

Canales: `whatsapp`, `pedidosya`, `uber_eats` y `manual`. La etiqueta del canal identifica el origen declarado; crear un pedido con `channel: "uber_eats"` no implica que exista una conexión real con Uber Eats. `externalOrderId` es opcional y, cuando existe, identifica el pedido del canal externo.

El carrito acepta entre 1 y 100 líneas. Cada cantidad es un entero de 1 a 100. `notes` de línea admite hasta 500 caracteres; notas del pedido, hasta 1000. El backend consulta productos y calcula los precios y totales: enviar `priceClp`, `totalClp`, `status` u otros campos no admitidos produce validación fallida.

Para delivery, enviar `deliveryMode: "delivery"` y una `deliveryAddress` no vacía de hasta 500 caracteres. El modo retiro no exige dirección.

La creación admite `conversationId` opcional con UUID de una conversación del mismo canal. El backend valida la relación y devuelve `conversationId` en el pedido (`null` si no existe vínculo). Omitirlo conserva la compatibilidad de los pedidos manuales anteriores. La conversación de origen no se cambia mediante la edición del borrador.

Editar usando la lista completa de líneas y la versión leída:

```json
{
  "expectedVersion": 2,
  "deliveryMode": "retiro",
  "items": [
    {
      "productId": "ba69144f-d94a-4dab-ae50-c5eaebfc5d88",
      "quantity": 1,
      "notes": ""
    }
  ],
  "notes": "Cantidad revisada con el cliente"
}
```

La edición no permite cambiar `channel`, `externalOrderId` ni la clave de idempotencia de creación. `PATCH /orders/:id` usa únicamente `expectedVersion`, sin otra clave de idempotencia: después de un timeout, consultar el pedido antes de intentar una nueva edición. Si cambió el precio del catálogo, editar recalcula el borrador; mostrar el nuevo resumen al trabajador antes de confirmar.

## Confirmación y estados

`POST /orders/:id/confirm` está reservado a `admin` y `atencion`. Acepta pedidos en `borrador` o `pendiente_revision` y recibe:

```json
{
  "expectedVersion": 3,
  "idempotencyKey": "d92fb036-b842-48f3-9cc2-48ea3419f1d5",
  "estimatedMinutes": 30
}
```

`estimatedMinutes` admite un entero entre 0 y 1440 o `null`, e informado por el personal. Omitirlo toma la estimación global configurada; enviar `null` confirma sin estimación, sin prometer un plazo. El servidor vuelve a comprobar disponibilidad y precios. Si cambió un precio respecto del resumen, responde `409` con código `PRICE_CHANGED`: actualizar el borrador, revisar el total y volver a confirmar de manera explícita.

El LLM prepara borradores y respuestas. La confirmación exige acción de una persona autorizada y no se solicita desde una salida automática del modelo.

Para avanzar o terminar el flujo, usar `PATCH /orders/:id/status`:

```json
{
  "status": "preparando",
  "expectedVersion": 4,
  "idempotencyKey": "90f06126-3836-4d22-987e-5bdfd04ee6e0",
  "reason": "Inicio de preparación"
}
```

Flujo principal: `borrador → pendiente_revision → confirmado → preparando → listo → entregado`. La confirmación dedicada también puede avanzar directamente de borrador a confirmado tras revisión humana. En el endpoint genérico, las transiciones implementadas son:

| Estado actual                         | Destinos permitidos                            |
| ------------------------------------- | ---------------------------------------------- |
| `borrador`                            | `pendiente_revision`, `rechazado`, `cancelado` |
| `pendiente_revision`                  | `rechazado`, `cancelado`                       |
| `confirmado`                          | `preparando`, `cancelado`                      |
| `preparando`                          | `listo`, `cancelado`                           |
| `listo`                               | `entregado`, `cancelado`                       |
| `entregado`, `rechazado`, `cancelado` | Ninguno                                        |

El rol cocina solo puede solicitar destino `preparando` o `listo`. Rechazo y cancelación exigen motivo no vacío (`422 REASON_REQUIRED` si falta). El endpoint genérico rechaza `status: "confirmado"`; no se permite usarlo para omitir la confirmación.

Para una misma operación, generar una UUID de idempotencia y conservarla junto con el mismo cuerpo al reintentar tras timeout. Para una operación nueva, generar otra UUID. Cambiar el cuerpo o la operación manteniendo una clave ya utilizada produce `409 IDEMPOTENCY_CONFLICT`. La respuesta agrega `Idempotent-Replayed: true|false` en creación, confirmación y transición.

Un reintento devuelve la respuesta guardada cuando se realizó la operación, que puede contener una versión anterior al estado actual del pedido. Tras resolver la operación, consultar `GET /orders/:id` para actualizar la pantalla. Una respuesta de conflicto debe llevar a recargar el objeto y revisar la situación; no repetir indefinidamente una petición con datos obsoletos.

## Conversaciones y mensajes

| Ruta                               | Roles               | Comportamiento                                                                       |
| ---------------------------------- | ------------------- | ------------------------------------------------------------------------------------ |
| `GET /conversations`               | `admin`, `atencion` | Lista conversaciones.                                                                |
| `POST /conversations`              | `admin`, `atencion` | Crea o recupera la identidad de conversación por canal y cliente externo.            |
| `GET /conversations/:id/messages`  | `admin`, `atencion` | Lista mensajes de la conversación.                                                   |
| `POST /conversations/:id/messages` | `admin`, `atencion` | Registra un evento identificado; no envía por sí solo una notificación al proveedor. |
| `POST /conversations/:id/takeover` | `admin`, `atencion` | Pasa la conversación a atención humana.                                              |
| `POST /conversations/:id/resume`   | `admin`, `atencion` | Reactiva explícitamente el modo automático.                                          |

Crear conversación:

```json
{
  "channel": "whatsapp",
  "externalCustomerId": "cliente-demo-001"
}
```

La identidad externa es un texto de 1 a 200 caracteres y no exige un número telefónico. Debe ser estable dentro del canal.

La creación responde `201` si es nueva o `200` si ya existe ese canal y cliente. El DTO expone `mode: "automatic" | "human"` y `assignedTo` (UUID del responsable o `null`), además de las identidades y fechas. Toma humana y reactivación no requieren cuerpo. Los listados de conversaciones y mensajes admiten la misma paginación `limit`/`offset` de pedidos; los mensajes se entregan del más reciente al más antiguo, por lo que una vista de chat puede invertirlos para mostrarlos cronológicamente.

Registrar mensaje:

```json
{
  "externalMessageId": "evento-demo-001",
  "body": "Hola, quisiera consultar la carta",
  "direction": "inbound"
}
```

`direction` admite `inbound` y `outbound`, con valor predeterminado `inbound`. El texto es obligatorio y admite hasta 10.000 caracteres. No enviar un campo adicional de canal: se deriva de la conversación. Un registro nuevo devuelve `201`. La identidad del evento es única por canal, incluso entre conversaciones: reenviar el mismo identificador, conversación, dirección y contenido devuelve el registro existente (`200`); reutilizarlo con datos diferentes produce `409 MESSAGE_ID_CONFLICT`.

Para Sebastián: conservar el ID real de cada evento en los adaptadores. Una respuesta del LLM no debe generar nuevos mensajes duplicados en cada reintento. Antes de cualquier envío automático al canal, volver a comprobar toma humana y pausa global; registrar un mensaje `outbound` no demuestra que el proveedor lo haya entregado.

## Asistente y métricas

Para evaluar una respuesta útil, atención o administración envía `POST /conversations/:id/messages/:messageId/useful-response` con `{ "responseMessageId": "<UUID>" }`. La consulta debe ser entrante y la respuesta saliente, de la misma conversación y con fecha igual o posterior. El servidor guarda el ID de la respuesta, el evaluador y la fecha de evaluación. Repetir el mismo vínculo devuelve `200` y conserva la evidencia original; cambiarlo devuelve `409`. No se aceptan fechas ni evaluadores elegidos por el cliente. En el DTO del mensaje, `usefulResponse` contiene `messageId`, `markedBy` y `markedAt`, o `null` si aún no se evaluó.

El personal debe comprobar que el contenido responde a la consulta; un saludo por sí solo no alcanza. `firstUsefulResponseAt` toma el tiempo registrado del mensaje saliente, no el momento de la evaluación. Esta medición usa registros locales y no certifica entrega al proveedor o al teléfono del cliente.

`GET /settings/assistant` y `PATCH /settings/assistant` permiten acceso a `admin` y `atencion`. La consulta devuelve `assistantPaused`, `estimatedMinutes`, `version` y `updatedAt`. Actualizar con:

```json
{
  "assistantPaused": true,
  "expectedVersion": 1,
  "estimatedMinutes": 45
}
```

El tiempo admite un entero de 0 a 1440 minutos o `null`. Omitir `estimatedMinutes` conserva el valor global anterior; enviar `null` lo borra para no ofrecer una estimación. La interfaz debe mostrar si el asistente está pausado y reflejar la respuesta guardada del servidor, no asumir éxito antes de recibirla.

`GET /metrics`, para `admin` y `atencion`, devuelve `ordersTotal`, `ordersByStatus` (array de `{status,count}`), `messagesTotal`, `conversationsAwaitingHuman`, `usefulResponse` y `evaluationNote`. Admite filtros opcionales `?from=<ISO con zona>&to=<ISO con zona>&scope=operational`. Usar `URLSearchParams` para codificar los valores. La ventana incluye `from` y excluye `to`; si existen ambos se exige `from < to`. Sin fechas conserva el histórico del alcance seleccionado. Los pedidos se seleccionan por creación y los mensajes por recepción local. Una respuesta posterior al fin de la ventana sigue asociada a una consulta recibida dentro de ella.

`scope` admite `operational` (predeterminado), `simulated` y `all`. Se excluyen del alcance operativo los pedidos de marketplace sandbox y los pedidos/mensajes vinculados a una conversación que tenga eventos simulados; una conversación mixta se trata conservadoramente como simulada. Los eventos de asistente se filtran por su propio modo. Es una clasificación técnica: un registro manual o con etiqueta de producción no certifica operación real. Se agregan contadores `marketplaces` (recibidos, importados, revisión, cancelación, sandbox/producción) y `assistant` (recibidos, preparados, intervención humana, fallos y estados de salida). Una respuesta preparada no prueba resolución; un pedido importado no prueba aceptación comercial ni entrega.

`conversationsAwaitingHuman` mantiene el estado actual de todas las conversaciones (`currentQueueScope: "all_current_conversations"`), independientemente del período. Cuenta conversaciones en modo humano; no certifica por sí solo que aún estén sin atender.

`usefulResponse` mantiene `samples`, `medianSeconds` y `percentUnder60` y agrega `inboundQueries`, `unmeasuredQueries`, `measurementCoveragePercent` y `timingSource: "local_message_receipt"`. La mediana y el porcentaje bajo 60 segundos corresponden solo a consultas evaluadas; la cobertura muestra cuántas siguen sin medir. Sin muestras, la muestra es cero y los estadísticos son `null`. El registro de mensajes por sí solo no etiqueta utilidad ni resolución automática. Estos datos no prueban ahorro de tiempo, retorno de inversión ni una reducción de errores sin línea base y evaluación adicional. Consultar el plan para las seis métricas de EVA 2.

### Registro del piloto

`POST /pilot-runs`, `GET /pilot-runs?limit=50&offset=0` y `GET /pilot-runs/:id` requieren `admin` o `atencion`. El POST valida `pilotRunSchema` de contracts: clave UUID, nombre, contexto `synthetic|restaurant`, período con zona, observaciones, línea base nullable, comparabilidad, valoraciones 1–5, costo nullable y notas. Ver [protocolo y CLI](PILOTO_Y_OPERACION.md) para una plantilla completa.

Una muestra nueva devuelve `201`; repetir el mismo cuerpo y clave por el mismo actor devuelve `200`, `Idempotent-Replayed: true` y la evidencia original. Cambiar el cuerpo conservando actor/clave devuelve `409`. El actor se obtiene de la sesión; el cuerpo no puede suplantarlo. No hay PATCH ni DELETE. Para corregir una observación, registrar otra muestra y explicar en notas cuál sustituye, sin sumar ambas.

La respuesta conserva observación declarada, indicadores con denominadores y nulos, más un `metricsSnapshot` calculado al registrar sobre el período: `all` para ensayo sintético y `operational` para restaurante. La instantánea no certifica independientemente la observación ni la clasificación del contexto. No almacenar nombres de clientes, teléfonos, claves o payloads reales en notas. Aplicar las migraciones hasta `007_marketplace_reconciliation.sql` antes de iniciar este candidato y actualizar permisos del rol runtime.

### Conciliación de marketplaces

`POST /marketplaces/commands/:id/reconcile` requiere administración y el cuerpo estricto `{expectedAttempt, acceptanceStatus, actionApplied, evidence}`. `expectedAttempt` es el número entero no negativo `attempts` del comando revisado. El estado admite `pending|accepted|rejected|cancelled`, la aplicación de la acción es booleana y la evidencia debe tener 10–1000 caracteres. La operación no envía solicitudes al proveedor.

La conciliación nueva sólo corresponde a una operación incierta con ese intento. El resultado y su auditoría se guardan en la misma transacción; repetir actor, comando, intento y contenido devuelve el acuse original sin repetir efectos. Cambiar el contenido o el actor de una conciliación registrada produce conflicto. Un reintento antiguo conserva su acuse y nunca concilia un intento posterior. Un resultado cancelado por el proveedor no puede resucitarse.

## Errores y comportamiento del cliente

Los errores exponen `code`, `message` y `requestId`, cuando este último está disponible. Conservar el ID de petición al reportar un problema y mostrar un mensaje comprensible al trabajador.

| HTTP  | Acción de la interfaz/adaptador                                                           |
| ----- | ----------------------------------------------------------------------------------------- |
| `401` | Solicitar autenticación; no repetir con el token inválido.                                |
| `403` | Informar falta de permisos; no intentar otra ruta para eludirlos.                         |
| `404` | Recargar listado o informar que el recurso no existe/no es accesible.                     |
| `409` | Recargar versión/estado; resolver conflicto o cambio de precio antes de una nueva acción. |
| `422` | Corregir cuerpo o campos señalados; no reintentar sin cambios.                            |
| `429` | Login limitado por IP; respetar `Retry-After` antes de volver a intentar.                 |
| `503` | Mantener el trabajo visible y permitir reintento controlado al recuperar el servicio.     |

Los parámetros `:id` deben ser UUID válidas. Un fallo de red después de confirmar no permite concluir si la operación se guardó: reintentar con la misma clave de idempotencia o volver a consultar su estado. Nunca crear un segundo pedido para compensar un timeout sin verificar el primero.

## Integración por integrante

- **Fabián:** usar DTOs `camelCase`, token Bearer, versiones devueltas y errores de negocio. Solicitar confirmación humana, mostrar el total que devolvió el backend y mantener el detalle de conflictos. Los datos de ejemplo de la UI se sustituyen por API al integrar cada vista.
- **Sebastián:** importar los esquemas de `@copiloto/contracts`, transformar entradas externas y validar antes de solicitar creación. Conservar identidades de evento y pedido. No enviar totales o estados decididos por el LLM. Confirmar por separado las credenciales y permisos de cada proveedor antes de declarar una integración real.
- **Boris:** mantener migraciones nuevas y reproducibles, integridad, permisos y transacciones. Publicar cualquier cambio incompatible del contrato antes de integrar el PR.

Los esquemas compartidos validan estructura; las reglas de transición, autorización, disponibilidad y concurrencia se resuelven en el backend y PostgreSQL. Las pruebas de contratos por sí solas no acreditan las reglas de negocio.
