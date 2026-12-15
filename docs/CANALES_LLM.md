# Canales y asistente híbrido

Actualizado el 30 de octubre de 2026. Esta guía describe el módulo implementado de Sebastián y las verificaciones locales registradas en [Avance de Sebastián](historial/AVANCE_SEBASTIAN.md). Las pruebas utilizan datos ficticios, reglas offline y proveedores controlados; no acreditan cuentas habilitadas ni entregas externas.

## Alcance y modos

El módulo normaliza entradas de WhatsApp, PedidosYa, Uber Eats y captura manual para preparar atención o borradores. El backend conserva precios, disponibilidad, permisos y confirmación humana. Los pedidos estructurados se validan directamente, sin pasarlos innecesariamente por el modelo.

| Modo        | Entrada y salida                                             | Qué acredita                                                     |
| ----------- | ------------------------------------------------------------ | ---------------------------------------------------------------- |
| `simulated` | Eventos ficticios y salida simulada identificable.           | Recorrido de prueba; ninguna entrega externa.                    |
| `manual`    | Registro del trabajador y sugerencia para copiar.            | Información guardada y texto sugerido, sin envío automático.     |
| `live`      | Callback autenticado y adaptador configurado explícitamente. | Solo lo que acrediten peticiones y estados reales del proveedor. |

La simulación mantiene identidades separadas de las conversaciones reales. Los accesos se verifican por proveedor; no se utilizan WhatsApp Web ni extracción de paneles como sustituto de una integración oficial. PedidosYa y Uber Eats están disponibles como entrada manual/simulada. WhatsApp y OpenAI tienen conectores opcionales, sin prueba remota acreditada.

## Rutas

Las rutas de personal requieren sesión Bearer de atención o administración; cocina no tiene acceso. La entrada usa `NormalizedInbound` del paquete compartido y rechaza precios o estados internos suministrados por el cliente.

| Ruta                                        | Operación                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /channels/status`                      | Configuración sin secretos; configurado no equivale a conectado.                                                         |
| `GET /channels/usage`                       | Ejecuciones del día UTC, reservas y uso informado por proveedor/modelo/estado. El costo facturado permanece desconocido. |
| `POST /channels/simulate`                   | Guardar entrada `simulated` o `manual` y responder `202` con `{event,replayed}`. No acepta `live` ni la procesa todavía. |
| `GET /channels/events?limit=...&offset=...` | Consultar inbox y resultados.                                                                                            |
| `GET /channels/events/:id`                  | Consultar un evento.                                                                                                     |
| `POST /channels/events/:id/process`         | Procesar o recuperar el resultado previo. Cuerpo vacío.                                                                  |
| `GET /conversations/:id/outbound`           | Hasta 100 sugerencias/salidas recientes de la conversación.                                                              |
| `POST /channels/outbound/:id/dispatch`      | Despachar o recuperar la salida. `{acknowledgeUncertain:true}` reconoce el riesgo al autorizar un reintento incierto.    |
| `GET /webhooks/whatsapp`                    | Verificar callback cuando está habilitado y configurado.                                                                 |
| `POST /webhooks/whatsapp`                   | Verificar HMAC de bytes originales, normalizar mensajes y guardar recibos del proveedor.                                 |

Los webhooks están desactivados inicialmente. La simulación autenticada no sustituye la firma del proveedor. Registrar entrada, procesar y despachar son operaciones separadas. La confirmación de un pedido sigue siendo una acción del personal en la API/escritorio de negocio.

## Ejemplos y comandos

Aplicar migraciones y cargar el catálogo ficticio solo en desarrollo, siguiendo la [guía de instalación](INSTALACION.md). Iniciar la API y usar un usuario de atención/admin. Conservar el `.env` existente y agregar las variables necesarias desde `.env.example`.

Los ejemplos `tests/channels/whatsapp-message.json`, `tests/channels/pedidosya-order.json` y `tests/channels/uber-eats-order.json` utilizan IDs del catálogo ficticio. Repetir un archivo conserva la identidad del evento; cambiar contenido con el mismo ID produce conflicto.

En PowerShell 7, sin escribir la contraseña como literal:

```powershell
$env:COPILOTO_USERNAME = Read-Host "Usuario de atención o administración"
try {
  $env:COPILOTO_PASSWORD = Read-Host "Contraseña" -MaskInput
  pnpm simulate:channel tests/channels/whatsapp-message.json --dispatch-simulation
  pnpm simulate:channel tests/channels/pedidosya-order.json
  pnpm simulate:channel tests/channels/uber-eats-order.json
} finally {
  Remove-Item Env:COPILOTO_PASSWORD -ErrorAction SilentlyContinue
}
```

`COPILOTO_API_URL` permite otro origen HTTPS o HTTP local; el valor inicial es `http://127.0.0.1:3001`. El simulador lee el JSON, autentica, ingresa y procesa el evento. `--dispatch-simulation` solo despacha salidas simuladas y nunca habilita envío real. En `manual` conserva sugerencias para copiar. La CLI tiene sintaxis verificada y sus rutas están cubiertas por integración; **la ejecución completa como CLI sigue pendiente**.

La evaluación sí se ejecutó con:

```powershell
pnpm evaluate:assistant
```

El [reporte de evaluación](evidencias/evaluacion-asistente.json) identifica reglas offline, 30 entradas sintéticas, esperado/observado y límites. No evalúa un modelo remoto ni latencia del proveedor.

## Configuración del backend

| Variable                                            | Uso y valor inicial                                                               |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `CHANNELS_WORKER_ENABLED`                           | Trabajador automático; `false`. También puede procesarse por la ruta autenticada. |
| `LLM_PROVIDER`                                      | `rules` u `openai`; inicialmente `rules`, sin llamada remota.                     |
| `OPENAI_API_KEY`, `OPENAI_MODEL`                    | Credencial/modelo explícitos para OpenAI, sin modelo implícito.                   |
| `LLM_TIMEOUT_MS`                                    | Límite de generación, hasta 15.000 ms.                                            |
| `LLM_MAX_OUTPUT_TOKENS`                             | Límite de salida por llamada remota.                                              |
| `LLM_DAILY_CALL_LIMIT`, `LLM_DAILY_TOKEN_LIMIT`     | Límites del día UTC; inicialmente `0`.                                            |
| `WHATSAPP_ENABLED`                                  | Recepción oficial; inicialmente `false`.                                          |
| `WHATSAPP_SEND_ENABLED`                             | Envío oficial; inicialmente `false`, separado de recepción.                       |
| `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`      | Verificación del callback y firma HMAC.                                           |
| `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` | Identidad y credencial de envío oficial.                                          |
| `WHATSAPP_GRAPH_VERSION`                            | Versión explícita de API, sin valor asumido.                                      |

Reglas y simuladores no llaman a un LLM cobrado. El presupuesto remoto reserva de forma conservadora antes de llamar y registra uso cuando existe; no es un límite monetario del proveedor ni una cotización. Datos ausentes no se convierten en costo cero. Nunca colocar secretos en renderer, variables `VITE_*`, ejemplos, logs o informes.

## Entrada, procesamiento y salida

```text
Proveedor / simulador / trabajador
              |
     Normalización y validación
              |
   channel_events + mensaje entrante
              |
     Procesamiento con token y lease
       /                    \
Reglas y catálogo       LLM validado
       \                    /
      Borrador o derivación humana
              |
       outbound_messages
              |
 Revalidar pausa, generación y catálogo
       /              |               \
Sugerencia manual  Simulación      Adaptador live
                                      |
                            channel_receipts
```

La entrada se guarda antes de procesarse. `channel_events` conserva identidad por `(channel,mode,external_event_id)`, hash, mensaje, conversación, fecha declarada y resultado. Reintentos idénticos recuperan el registro; una identidad con otro contenido produce conflicto. La identidad del mensaje usa un hash estable de modo e ID externo para separar simulación y live.

El procesador utiliza `processing_token`, `lease_until` e intentos. La llamada al LLM ocurre **sin mantener una transacción abierta**. Antes de guardar comprueba token, pausa, modo, generación y versión. Un trabajo interrumpido se deriva, sin repetir ciegamente una llamada remota. Estados de evento: `received`, `processing`, `completed`, `human_required`, `failed` y `cancelled`.

Al finalizar se consulta de nuevo el catálogo y se reconstruyen las FAQ con precios/disponibilidad vigentes. `outbound_messages.catalog_hash` captura IDs, nombres, precios, disponibilidad y versiones. Si cambia antes de despachar, la salida pendiente se cancela: no se envía automáticamente una cotización obsoleta.

Cada evento tiene una salida y clave de operación como máximo. Estados: `suggested`, `pending`, `sending`, `simulated`, `sent`, `failed`, `uncertain` y `cancelled`. Una sugerencia no se envía; una simulación registra solo el ensayo. `sent` representa aceptación del adaptador y `provider_status` distingue después enviado, entregado, leído o fallido si el proveedor lo informa.

El envío persiste `sending` antes del efecto externo. Después mantiene bloqueos de configuración, conversación y productos durante comprobación y envío, con límite de **10 segundos**. Esta serialización evita un despacho posterior a una toma humana ya confirmada; una toma humana puede esperar a un envío iniciado antes de confirmar su cambio. No se puede retirar una petición ya aceptada por el proveedor. Una caída durante el envío deja incertidumbre y no genera reenvío automático al reiniciar.

Timeout, fallo de red, respuesta 5xx/408 o comprobante inválido pueden indicar que el proveedor ya aceptó el mensaje. Se guardan como `uncertain`: comprobar el proveedor antes de reintentar. `acknowledgeUncertain` no garantiza que un segundo envío sea inocuo. El adaptador no reintenta internamente y repetir una respuesta no crea otra comanda.

## Pausa y toma humana

`automation_epoch` cambia al tomar o reactivar una conversación. Las salidas capturan su generación y `settings_version`. Al finalizar y antes del envío se comprueba modo automático, pausa desactivada y referencias vigentes. Tomar y luego reactivar no habilita un resultado anterior.

La pausa o el cambio de modo cancelan las salidas pendientes correspondientes. Las consultas especiales, ambiguas, reclamos y solicitudes de persona pasan a revisión. Una petición externa ya aceptada conserva su evidencia y límites; cambiar un estado local no prueba cancelación por el proveedor.

## Cuenta técnica, modelo y precios

`copiloto-assistant`, ID `00000000-0000-4000-8000-000000000004`, está inactivo y su hash no es una codificación scrypt aceptada. Atribuye borradores e historial. Las pruebas comprueban que no puede iniciar sesión ni confirmar incluso con una sesión sintética insertada.

El modelo identifica intención y propone productos, cantidades, datos faltantes y texto. No tiene herramientas para SQL ni decide precios, roles, disponibilidad física o confirmación. Se validan esquema, catálogo, cantidades y reglas; la prosa se reconstruye en código para evitar precios/confirmaciones inventados. Ingredientes especiales, alérgenos, reclamos, solicitudes de persona e instrucciones para cambiar reglas se derivan.

`rules` es un respaldo conservador offline con coincidencias explícitas, no un LLM. OpenAI usa Responses y salida estructurada sin herramientas, con pruebas de respuestas controladas. La calidad de un modelo real se evalúa por separado.

`llm_runs` conserva proveedor/modelo, resultado, reserva, uso informado, duración y error. Estados: `running`, `completed`, `failed`, `timeout`, `budget_exceeded` y `cancelled`. Se comprueba presupuesto antes de llamar; errores y reservas permanecen trazables. `GET /channels/usage` agrupa el día UTC y mantiene el costo facturado como desconocido.

## Persistencia y fechas

`004_channels_assistant.sql` agrega actor técnico, `automation_epoch` y cuatro tablas: `channel_events`, `outbound_messages`, `channel_receipts` y `llm_runs`. Conserva las migraciones anteriores. Claves compuestas impiden mezclar canal, conversación, mensaje o modo, con `ON DELETE RESTRICT`.

`channel_receipts` guarda callbacks antes de responder, incluso si llegan antes de asociar su ID a una salida. Las consultas reconcilian esos recibos durables para conservar estados tempranos. No modifican por ello el estado interno de cocina.

`occurred_at` es la fecha declarada por fuente/simulador. `created_at`, tiempos de mensajes, duración y `provider_status_at` son registros locales; este último indica recepción local del estado informado. **No son fechas externas certificadas de entrega o lectura.** La evaluación de respuesta útil de Boris permanece explícita y humana: un comprobante técnico no acredita utilidad por sí mismo.

## Escritorio

La conversación agrega **Respuestas preparadas**, con texto literal, sugerencias copiables, simulación explícita, fallos e incertidumbre. Copiar no realiza un envío. Los estados inciertos indican revisar el proveedor y no ofrecen reintento automático. El historial sigue visible al tomar la conversación.

Tipos y compilación del escritorio aprobaron. El recorrido completo de esta nueva UI mediante botones y el instalador Windows siguen pendientes; las pruebas integradas siguientes utilizan API y PostgreSQL.

## Verificaciones ejecutadas

| Control                                           | Resultado local                                                                                                                                           |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tipos, unitarias y compilación                    | `pnpm check`: **77 pruebas** y build aprobados.                                                                                                           |
| Duplicados, identidad, permisos, pausas y errores | PostgreSQL: **50 casos hoja**, sin omisiones; 53 entradas contando tres contenedores de subpruebas.                                                       |
| Catálogo durante generación/antes de enviar       | FAQ con datos actuales o salida pendiente cancelada.                                                                                                      |
| Callback anterior al comprobante                  | Recibo guardado y reconciliado.                                                                                                                           |
| Cuenta técnica                                    | Inactiva, sin login ni confirmación automática.                                                                                                           |
| Corpus offline                                    | **30/30**: 10 FAQ, 8 pedidos claros, 6 ambiguos/especiales, 3 de persona y 3 de inyección; cero confirmaciones automáticas/precios inventados observados. |
| Diez pedidos simulados                            | **10/10** entregados, 4 WhatsApp/3 PedidosYa/3 Uber Eats, 40 transiciones humanas y reintentos sin duplicados.                                            |
| Reinicio y recuperación                           | **15 tablas**, seis controles aprobados, dos bases temporales propias eliminadas y cero fallos de limpieza.                                               |
| CLI                                               | Sintaxis y rutas verificadas; recorrido completo como CLI pendiente.                                                                                      |
| UI completa, instalador, LLM y canales reales     | Pendientes de validación propia.                                                                                                                          |

La recuperación incluye inbox, sugerencias manuales y uso offline además del núcleo. Reporte local: `tmp/recovery/recovery_2026-10-30T20-12-39-460Z_2e5e2b21-f126-4faa-b883-7107d3ec3147.json`. El resumen de entrega se identifica en `docs/evidencias/sebastian.json`; el [reporte del corpus](evidencias/evaluacion-asistente.json) está versionado.

PR, revisión cruzada y CI deben corresponder al commit final. Las verificaciones locales no promueven por sí solas `dev`, `test` o `main`. Piloto y línea base siguen siendo necesarios para medir ahorro, facilidad de uso, errores comparativos, costo mensual y ROI.

## Referencias

La [documentación oficial de Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses) respalda el formato. El esquema no sustituye permisos, disponibilidad ni precios calculados por el backend.

La consulta principal de Meta devolvió HTTP 429. La [referencia del SDK oficial para webhooks](https://whatsapp.github.io/WhatsApp-Nodejs-SDK/api-reference/webhooks/start/) pertenece a un **proyecto archivado** y se utilizó como apoyo. Antes de habilitar `live`, confirmar requisitos actuales, versión, permisos, firma, callback y envío en documentación vigente y en la cuenta del local.
