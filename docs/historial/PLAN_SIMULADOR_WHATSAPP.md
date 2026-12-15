# Plan de desarrollo del simulador de mensajería WhatsApp

Fecha: **9 de noviembre de 2026**, America/Santiago. Responsable: **Boris**. Estado: **primera implementación local y respuesta humana simulada verificadas**. Base examinada al elaborar el plan: `main`, commit `5511114e3a9b2b87788aaf281f32070899c940bc`.

El plan original y sus estimaciones se conservan debajo como referencia de alcance. Ya existe la carpeta hermana `Simulador_WhatsApp` y está implementado el recorrido A de texto, tarjetas sintéticas y recuperación, además de B1 (respuesta humana). Los datos multimedia estructurados, la memoria conversacional y el webhook de proveedor siguen siendo ampliaciones. Estado y arranque actuales: [guía de testeo](../TESTEO_SIMULADOR.md) y [evidencia](../evidencias/simulador-integrado.json). Las tablas de «situación observada» describen la base previa al desarrollo.

## 1. Resultado esperado

Construir una aplicación de escritorio independiente para representar al cliente de un restaurante. Su interfaz reproduce la distribución, colores y acciones básicas de la imagen aportada: barra lateral, lista de chats, buscador, filtros, conversación, burbujas y compositor. Al enviar un mensaje, éste debe ingresar realmente a la API de pruebas del Copiloto, aparecer en su conversación y producir una respuesta o derivación observable. Las respuestas automáticas efectivamente despachadas en modo simulado regresan al chat del cliente virtual.

La primera demostración debe permitir ver dos ventanas: **simulador como cliente** y **Copiloto como atención/cocina**. El pedido sólo llega a cocina después de la confirmación del trabajador en Copiloto. El simulador no fija precios, confirma pedidos ni modifica directamente PostgreSQL.

Nombre visible propuesto: **Simulador de mensajería · DEMO**. Se usarán contactos, fotos, teléfonos y conversaciones ficticios. La captura se utiliza como referencia visual; sus datos personales no se convertirán en datos de prueba.

## 2. Ubicación y separación del proyecto

Estructura prevista para la futura implementación:

```text
Proyecto innovacion/
├── Copiloto_digital/                 # Aplicación principal existente
│   └── docs/PLAN_SIMULADOR_WHATSAPP.md
└── Simulador_WhatsApp/               # Proyecto hermano, por crear al implementar
    ├── package.json
    ├── pnpm-lock.yaml
    ├── .env.example
    ├── electron/                    # Ventana, IPC y acceso controlado a archivos
    ├── src/ui/                      # Chats, conversación, compositor y ajustes
    ├── src/bridge/                  # Cliente autenticado de la API del Copiloto
    ├── src/domain/                  # Mensajes, sesiones, estados y correlación
    ├── src/storage/                 # Persistencia local y migraciones del simulador
    ├── fixtures/                    # Personas, mensajes y archivos sintéticos
    ├── scenarios/                   # Campañas repetibles y fallos controlados
    ├── tests/                       # Contratos, integración y E2E
    ├── docs/                        # Instalación y guion de demostración
    └── release/                     # Ejecutables generados, ignorados en Git
```

Ruta prevista: `<carpeta-proyectos>/simulador-whatsapp-copiloto` (carpeta hermana junto a `copiloto-digital`). Este documento se guarda en el proyecto actual; la carpeta hermana y sus archivos se crearán en la implementación. Tendrá dependencias, configuración, perfil Electron y datos propios. Si se versiona, tendrá su propio repositorio y `main`; no es necesario recrear las ramas retiradas del Copiloto.

Tecnología propuesta: **Electron + React + TypeScript + Vite**, usando como referencia las versiones ya validadas del Copiloto y un lockfile propio. Persistencia **SQLite local**, accesible sólo desde el proceso principal/servicio interno. La primera tarea debe validar el driver y su empaquetado Windows antes de depender de él.

Los contratos se fijarán a una versión/commit del Copiloto. Al estar fuera de su monorepo, no se supondrá que `workspace:*` resuelve entre carpetas hermanas: se preparará un paquete local versionado de contratos o un snapshot validado mediante pruebas de compatibilidad, sin publicación obligatoria en npm.

## 3. Capacidades actuales y dependencias reales

| Capacidad | Situación observada | Decisión del plan |
|---|---|---|
| Entrada de texto simulada | Existe `POST /channels/simulate`, autenticado para atención/admin. | Reutilizarla para la primera entrega, siempre con `mode: simulated`. |
| Procesamiento y respuestas | Existen procesamiento de evento, outbox y despacho simulado. | Mostrar en el chat sólo respuestas realmente despachadas; una sugerencia no equivale a envío. |
| Historial | La API conserva conversaciones, mensajes y eventos. | Consultar por sus IDs y paginar; conservar también el estado local del simulador. |
| Reintentos | El mismo ID con el mismo contenido recupera el evento; otro contenido produce conflicto. | Persistir ID y payload antes de transmitir y conservarlos al reintentar. |
| Adjuntos y datos enriquecidos | El contrato normalizado actual sólo conserva texto y un pedido estructurado opcional. El adaptador WhatsApp convierte mensajes no textuales en un aviso de atención humana. | Primera entrega: tarjeta local y aviso explícito. Multimedia estructurada requiere ampliar el Copiloto. |
| Respuesta humana | La API puede registrar mensajes salientes, pero eso no los despacha. La UI actual no tiene compositor de respuesta humana. | Incorporar un submódulo adicional en Copiloto si se quiere responder manualmente desde su ventana y entregar esa respuesta al simulador. |
| Memoria de conversación | El asistente recibe el texto actual, catálogo y tiempo estimado, sin historial. | Demo inicial con solicitudes completas. Interpretar «sí», «dos más» o «la misma dirección» necesita contexto conversacional adicional. |
| Checks de entrega/lectura | `simulated` no devuelve ID de proveedor; los callbacks actuales actualizan salidas `live`. | Modelar checks propios del simulador y rotularlos como simulados. No inferir lectura humana desde un evento completado. |
| Webhook firmado | Existe receptor con firma HMAC, teléfono esperado y recibos de estado. Normaliza los mensajes como `live`. | Probarlo sólo en una segunda instancia aislada, con transporte ficticio obligatorio que impida llamadas a Meta. |

Referencias del repositorio: [contrato](../../packages/contracts/src/channels.ts), [rutas de canales](../../apps/api/src/channels/routes.ts), [adaptadores](../../apps/api/src/channels/adapters.ts), [servicio](../../apps/api/src/channels/service.ts), [conversaciones](../../apps/api/src/conversations.ts), [entrada del asistente](../../apps/api/src/channels/assistant.ts), [CLI reutilizable](../../apps/api/scripts/simulate-channel.mjs) y [E2E actual](../../tests/e2e/system.mjs). El E2E S10 ya ejercita la CLI de canales; la frase que la deja pendiente en `CANALES_LLM.md` es anterior a esa evidencia.

## 4. Diseño de la interfaz tomando la imagen como referencia

| Zona | Funciones previstas | Prioridad |
|---|---|---|
| Barra lateral estrecha | Chats, archivados y ajustes; iconos de llamadas/estados si se incluyen, identificados como demostración local. | Chats/ajustes en A; otros en B. |
| Columna de chats | Avatar ficticio, nombre, último mensaje, hora, contador no leído, chat seleccionado y orden por actividad. | A. |
| Buscador y filtros | Buscar por nombre/texto; Todos, No leídos y Favoritos. Grupos se trata como extensión visual. | A, salvo grupos. |
| Cabecera del chat | Avatar, nombre, identidad de cliente virtual, búsqueda dentro de conversación y menú contextual. | A. |
| Historial | Fondo oscuro con patrón propio, mensajes salientes verdes y entrantes oscuros, fecha/hora, separadores por día y desplazamiento a recientes. | A. |
| Compositor | Texto multilínea, emojis, adjuntar y enviar. Enter envía; Shift+Enter agrega línea; respetar composición de caracteres. | A. |
| Tarjetas | Imagen, audio, documento con nombre/tamaño, sticker y ubicación; estado de soporte visible. | Marcadores en A; contenido enriquecido en B. |
| Menú de mensaje | Copiar, responder/citar, reenviar, información y acciones de edición/eliminación con alcance definido. | Copiar/información en A; resto B. |
| Controles de campaña | Elegir cliente, escenario, latencia y desconexión. Diagnóstico con IDs y payloads en un panel ocultable para el operador. | A. |

Mantener la proporción aproximada de la captura: barra de iconos, columna de chats de alrededor de un tercio del ancho y conversación en el resto. Validar 1366×768 y 1920×1080, teclado, foco visible y escalado Windows. La vista normal debe mostrar la conversación; los detalles de transporte quedan en diagnóstico.

## 5. Inventario funcional de WhatsApp y tratamiento de los datos

**A**: primera entrega demostrable. **B**: ampliación posterior. **Local**: función del simulador, sin afirmar que genera un evento oficial ni que Copiloto la interpreta.

| Opción | Simulador y dato que conservar | Tratamiento en Copiloto / alcance |
|---|---|---|
| Texto, emojis, saltos y formato | Cuerpo original; renderizado seguro de negrita/cursiva/código si se incorpora. | A: texto validado, conservando su significado; nunca HTML ejecutable. |
| Enlaces y vista previa | URL como texto; vista previa sintética opcional. | A: no descargar automáticamente destinos externos. |
| Buscar, favoritos, no leídos, fijar, archivar y silenciar | Preferencias locales por chat y búsqueda paginada. | A: no alteran eventos ni pedidos del Copiloto. |
| Responder citando | ID y vista del mensaje citado, autor y fragmento. | B: ampliar contrato para contexto; no fingir que el backend actual recibe esa relación. |
| Reenviar | Mensaje nuevo con ID propio y referencia al original. | B: distinto de reintentar el transporte, que reutiliza ID y cuerpo. |
| Editar | Borrador editable; mensaje enviado conserva original y revisión local. | B: no reenviar silenciosamente otro cuerpo con el mismo ID; edición no modifica un pedido confirmado. |
| Eliminar para mí / limpiar chat | Ocultar o eliminar representación local con alcance explicado. | B/local: no borra la auditoría del Copiloto. |
| Eliminar para todos | Tombstone «mensaje eliminado», referencia y fecha. | B: semántica interna de pruebas; mapear al proveedor sólo después de verificar soporte. No cancelar pedidos automáticamente. |
| Reacciones | Emoji, mensaje objetivo y alta/cambio/retiro. | B: guardar como interacción, no como un pedido nuevo ni una confirmación comercial. |
| Imagen y caption | ID local de archivo, MIME detectado, tamaño, hash, dimensiones y descripción. | A: tarjeta/aviso humano. B: transporte y visualización de metadata; OCR es trabajo adicional explícito. |
| Nota de voz y audio | Archivo, MIME, duración, indicador de voz y transcripción opcional con origen. | A: fixture y aviso humano. B: reproducción/grabación con permiso explícito de micrófono; transcripción separada, nunca inventada ni presentada como interpretación actual. |
| Video, videonota y GIF | Archivo, duración, miniatura y caption cuando corresponda. | B/local y fallback; verificar qué formato entrega el perfil de Cloud API elegido. |
| Documentos/PDF/ZIP | Nombre seguro, MIME real, bytes, hash y caption. | A: tarjeta sintética/aviso humano; B: descarga local controlada. No abrir ZIP/ejecutables automáticamente. |
| Stickers estáticos/animados | Archivo/fixture y tipo. | A: marcador; B: visualización, sin inferir intención de pedido. |
| Ubicación fija | Latitud/longitud, nombre y dirección declarada. | A: marcador humano. B: datos estructurados; una coordenada no basta para confirmar domicilio/reparto. |
| Ubicación en tiempo real | Secuencia local de puntos y duración de simulación. | B/local: no asumir que todos esos puntos están disponibles en Cloud API. |
| Contactos compartidos | Uno o varios nombres y teléfonos ficticios; referencia de contacto. | A: marcador; B: estructura. Compartir un contacto no cambia al remitente original. |
| Botones y listas | ID de opción y texto visible, asociados al mensaje que originó la selección. | B: ampliar normalización; validar el ID contra opciones ofrecidas por el negocio. |
| Catálogo, consulta de producto y carrito | Referencia de producto/retailer, cantidades y notas. | B: mapping al catálogo interno; precio, disponibilidad y borrador se validan en el servidor. |
| Plantillas y Flows/formularios | Nombre/idioma, campos, opción seleccionada y respuesta estructurada. | B: fixtures y validación; no se necesita aprobación real para una maqueta local. Capacidades de cuenta/versionado se verifican antes de emular fidelidad de proveedor. |
| Bienvenida, ausencia, respuestas rápidas y etiquetas del negocio | Textos predefinidos, horario/condición y clasificación local de chat. | B: escenarios de atención; separar sugerencia, automatización y entrega. No simular que una regla visual configuró una cuenta real. |
| Pegar, arrastrar, cámara y álbum/múltiples adjuntos | Origen del archivo, colección y orden de elementos. | A: selector de fixtures; B: ingreso de archivos/cámara con permisos y límites. Cada elemento debe conservar su identidad y estado. |
| Encuestas y votación | Pregunta, opciones, voto y autor ficticio. | B/local o caso no soportado; no convertir el voto en una compra. |
| Presencia, escribiendo, en línea y última vez | Estado local con temporización controlada. | Efecto visual; no acredita actividad real del trabajador ni genera pedido. |
| Enviado, entregado, leído, fallido y reintentos | Estado, origen del estado, intento, fecha y error. | A: estados simulados. B: callbacks del arnés aislado, correlacionados por ID. |
| Mensajes temporales/ver una vez | Política visual y vencimiento local del contenido. | B/local: no prometer borrado de datos ya recibidos en auditoría o pedidos. |
| Avisos de sistema, cambio de número y tipo desconocido | Tipo, remitente, fecha, contexto y motivo de no soporte. | B: mostrar/revisar; no fusionar identidades ni reasignar pedidos automáticamente. |
| Publicidad/referencia de origen | Metadata sintética de campaña/referral cuando se pruebe esa forma. | B: conservar procedencia sin considerarla instrucción de negocio. |
| Grupos, comunidades, estados, canales y difusión | Pantallas/fixtures opcionales con participantes/origen separados. | Fuera del circuito inicial de pedidos individuales. Verificar capacidades específicas antes de proponer ingestión por API; no tratar al grupo como un cliente único. |
| Llamadas, videollamadas, pagos y dispositivos vinculados | Representación opcional de control local o de función no implementada. | Sin telefonía, cobros ni vinculación real en este plan. Aportan poco a demostrar entrada de pedidos. |
| Perfil, bloquear, reportar y configuración | Preferencias locales, avatar ficticio y bloqueo de transmisión del cliente de prueba. | No cambia bloqueo/privacidad de cuentas reales ni permisos del Copiloto. |

Este inventario cubre las familias relevantes para diseñar las pruebas; no convierte todas las funciones del cliente WhatsApp en capacidades del conector. La colección oficial de Meta distingue ejemplos de texto, media, contactos, ubicación, reacciones, estados, botones y pedidos; se usará para fijar los fixtures de fidelidad. [Colección oficial](https://www.postman.com/meta/whatsapp-business-platform/overview), [referencia de recepción](https://www.postman.com/meta/whatsapp-business-platform/request/cy6hnq7/received-text-message) y [referencia de contactos/componentes](https://www.postman.com/meta/whatsapp-business-platform/request/36ymkut/received-contact-messages).

No se copiarán límites del cliente de escritorio a Cloud API. El ZIP grande de la captura no define qué admite nuestro conector. A tendrá archivos sintéticos pequeños y un límite propio configurable —por ejemplo 5 MiB por archivo local—, identificado como límite del simulador. En B se fijarán MIME/tamaños/capacidades del perfil API verificado y se ensayarán sus bordes, sin generar archivos enormes para probar metadata inválida.

## 6. Arquitectura y flujo de la primera entrega

```mermaid
flowchart LR
  C[Cliente virtual: interfaz del simulador] --> I[IPC validado y puente en proceso principal]
  I --> A[API Copiloto en perfil de demostración]
  A --> P[PostgreSQL de demostración]
  A --> R[Reglas / revisión humana]
  R --> O[Outbox y despacho simulated]
  O --> I
  I --> C
  A --> T[Atención revisa y confirma]
  T --> K[Cocina prepara y marca listo]
```

Secuencia prevista, reutilizando la API existente:

1. Iniciar Copiloto con **perfil de demostración**: PostgreSQL propio y API loopback, por ejemplo puerto 3002. Preparar un arranque/build de su escritorio con `VITE_API_URL` para esa API y un perfil local de demostración separado. No retargetear silenciosamente el entorno operativo del usuario.
2. El puente del simulador autentica una cuenta de pruebas de atención. Credenciales y Bearer permanecen en memoria del proceso principal; no se incluyen en renderer ni en URLs.
3. El cliente escribe un mensaje. Antes de transmitir, SQLite guarda un ID estable y el cuerpo exacto. Los clientes se identifican con un namespace de campaña, por ejemplo `sim:<runId>:cliente-001`.
4. Enviar `POST /channels/simulate` con `channel: whatsapp`, `mode: simulated`, ID de evento, ID de cliente, fecha y texto. Guardar `event.id`, `conversationId` y `messageId` que devuelve el servidor. HTTP 202 acredita aceptación de la entrada, no su interpretación ni lectura humana.
5. Procesar con `POST /channels/events/:id/process`. En la primera entrega el trabajador automático estará desactivado y el puente será el único coordinador de este paso, evitando competencia innecesaria.
6. Consultar evento/outbound. Si queda en revisión humana, mostrar ese estado; no enviar al cliente una sugerencia privada del personal. Despachar sólo la salida del evento que esté `pending` y cuyo modo sea `simulated`.
7. Recuperar mensajes y salidas de esa conversación. Mostrar la respuesta efectivamente despachada. Deduplicar por IDs: los mensajes del despacho usan `externalMessageId = outbound:<outbound.id>`; no comparar únicamente texto/hora.
8. Consultar cambios con polling acotado, inicialmente cada segundo mientras la campaña esté activa, retroceso ante fallos y sin solicitudes solapadas. Usar paginación de hasta 100 registros y recuperación al reconectar. SSE/WebSocket sólo si una medición posterior lo justifica.
9. El trabajador utiliza Copiloto para revisar y confirmar el borrador; cocina conserva su flujo actual. El simulador observa el resultado de la conversación, sin adjudicarse permisos de atención/cocina.

Los checks tendrán un registro propio de origen: `local`, `api` o `virtual_receipt`. Un reloj indica pendiente local; «aceptado/persistido» proviene de la API; los dobles checks y lectura azul son controles virtuales identificados. Ni `completed` ni `simulated` prueban recepción o lectura por una cuenta real de WhatsApp.

## 7. Datos, persistencia y compatibilidad

Entidades locales previstas:

| Entidad | Campos mínimos y finalidad |
|---|---|
| Campaña | `runId`, versión de escenario, SHA del Copiloto, inicio/fin, perfil y semilla reproducible. |
| Cliente/chat | ID estable de campaña, nombre/avatar ficticios, preferencias, chat virtual y `conversationId` real devuelto. |
| Mensaje | ID local, ID externo estable, dirección, tipo, texto original, fecha de origen/recepción y referencias de contexto. |
| Intento de entrega | Payload exacto/hash, intento, inicio/fin, estado/error y decisión de reintento. |
| Correlación | `eventId`, `messageId`, `outboundId`, `conversationId`, `orderId` cuando exista e ID de proveedor sólo si el arnés lo genera. |
| Adjunto | ID, ruta interna controlada, nombre, MIME, bytes, hash y disponibilidad. No guardar un binario dentro del evento normalizado. |
| Recibo virtual | Mensaje objetivo, estado, fecha, origen del recibo y deduplicación. |
| Evidencia | Caso, esperado/observado, resultado, tiempos y referencias redactadas; sin sesiones ni secretos. |

Contrato actual hacia Copiloto: IDs de hasta **200 caracteres**, texto entrante de **1–10.000 caracteres**, fecha ISO con zona horaria; texto saliente actual de hasta **4.000 caracteres**. El servidor limita el cuerpo HTTP a **64 KiB**. Son límites del código revisado, no límites oficiales de WhatsApp. El esquema es estricto: agregar `attachments`, `profile`, `location` o `context` hoy produce rechazo, aunque el simulador sí los conserve localmente.

La extensión B propondrá un DTO discriminado por tipo y metadatos versionados, acompañado de migración, límites, normalizador, almacenamiento y visualización en Copiloto. Se conservarán por separado hora declarada y hora de recepción. Nombres de perfil y teléfonos no se usarán como claves primarias. El ID de proveedor se tratará como identificador opaco.

Para probar sobres de proveedor se conservará el envelope correspondiente: `object`, `entry`, `changes`, `metadata`, `messages` o `statuses`, más `id/from/timestamp/type` y la estructura propia del tipo. El contrato normalizado del Copiloto y el envelope de WhatsApp son dos formatos diferentes. Los ejemplos oficiales se fijarán en M0; no se completarán campos desconocidos por intuición. [Referencia oficial de recepción](https://www.postman.com/meta/whatsapp-business-platform/request/cy6hnq7/received-text-message).

«Reiniciar demo» crea una nueva campaña y puede limpiar sus datos locales; no elimina por defecto conversaciones ni pedidos del Copiloto. La limpieza del backend se hará mediante el procedimiento de su base dedicada, con identificación explícita de la campaña/propiedad de los datos.

## 8. Módulos, tareas y aceptación de la entrega A

Estimación para **una persona**, en horas efectivas; es una planificación, no tiempo ya ejecutado. Orden secuencial M0 → M1 → M2 → M3 → M4 → M5 → M6 → M7. Fixtures y casos de aceptación pueden prepararse junto con la interfaz.

| Módulo / sesión | Trabajo específico | Resultado comprobable | Horas |
|---|---|---|---|
| M0 · Contratos y entorno | Fijar SHA, endpoints/DTO, probar elección SQLite y empaquetado mínimo, definir perfil demo/puertos, tres clientes y catálogo ficticio, casos base y versión de fixtures. | Acuerdo de compatibilidad y arranque mínimo sin tocar datos operativos. | 3–4 |
| M1 · Ventana e interfaz | Crear proyecto independiente; configurar Electron seguro, layout oscuro, paneles, estilos, escalado y navegación/atajos. | Ventana navegable similar a la referencia en ambas resoluciones previstas. | 5–7 |
| M2 · Chats y compositor | Clientes ficticios, búsqueda/filtros, no leídos/favoritos, historial/fechas, texto/emojis/multilínea, borradores y validaciones. | Cambiar entre tres chats sin perder texto ni mezclar mensajes. | 4–6 |
| M3 · Puente bidireccional | Login en proceso principal, ingreso/procesamiento/dispatch, correlación y recepción de respuestas; estados de sugerencia/revisión diferenciados. | Texto del cliente aparece en Copiloto y respuesta automática despachada regresa al chat correcto. | 6–8 |
| M4 · Persistencia y recuperación | SQLite, journal de intentos, paginación, cola por chat, reintentos exactos, sesión vencida, reinicio y desconexión. | Recuperación sin burbujas, eventos ni borradores duplicados. | 4–6 |
| M5 · Tipos no textuales iniciales | Tarjetas sintéticas de imagen/audio/documento/sticker/ubicación/contacto, metadata local y aviso de revisión al Copiloto. | La UI distingue tarjeta local y dato realmente recibido; no aparenta OCR ni transcripción. | 3–4 |
| M6 · Escenarios y QA | Selector de campañas/fallos, E2E dos ventanas, roles, seguridad, reconexión, revisión y recorrido hasta cocina. | Matriz de aceptación ejecutada, resultados y defectos registrados. | 5–7 |
| M7 · Entrega demostrable | Empaquetar x64, verificar perfiles separados, instrucciones de arranque/cierre, escenario reiniciable, guion y capturas/video. | Demostración reproducible desde el paquete y pasos documentados. | 3–4 |

**Entrega A completa: 33–46 horas; reservar 20% → aproximadamente 40–56 horas.** Un primer recorrido de texto debería aparecer al terminar M3, pero todavía necesitará M4–M7 para una demostración recuperable y verificada. La duración calendario depende de las horas disponibles por jornada; no se fija una fecha sin esa disponibilidad.

## 9. Ampliación B y cambios necesarios en Copiloto

| Bloque | Tareas concretas | Dependencia / aceptación | Horas adicionales |
|---|---|---|---|
| B1 · Respuesta del trabajador | Compositor humano en Copiloto; outbox explícito, autoría, idempotencia y despacho simulado; reglas para toma humana. | El trabajador escribe desde Copiloto y el cliente virtual recibe exactamente una respuesta. Registrar un mensaje no se presenta como envío. | 8–12 |
| B2 · Multimedia estructurada | DTO/migración y UI, carga/lectura de media controlada, caption, contactos y ubicación, límites y fallback por tipo. | La información llega estructurada, puede revisarla el personal y no implica extracción automática del contenido. | 18–28 |
| B3 · Interacciones | Citas, reacciones, edición/eliminación auditadas, botones/listas y mapping de catálogo; fixtures de formatos no soportados. | Ninguna interacción altera por sí sola precios, identidad o pedidos confirmados; desconocidos pasan a revisión. | 10–16 |
| B4 · Conversación incremental | Historial acotado y estado del pedido provisional, resolución de referencias, expiración/contexto, concurrencia y revalidación final. | «Quiero dos» → producto → retiro/delivery → dirección produce un borrador coherente, sin crear uno por cada fragmento. | 16–24 |
| B5 · Fidelidad del webhook | Instancia/API/DB de pruebas, HMAC de bytes originales, envelope, transporte ficticio obligatorio y callbacks, retrasos/duplicados/desorden/ACK perdido. | Se ejercita el receptor real del código sin contacto con Meta ni uso del entorno operativo. | 12–18 |
| B6 · Cierre ampliado | Regresión cruzada, validación de archivos, estados, versiones de contrato y paquete Windows de ambos componentes. | Repetición completa y evidencia vinculada a sus SHAs. | 8–12 |

**Ampliación B: 72–110 horas adicionales; con 20% de reserva, 87–132 horas.** Estas estimaciones no incluyen OCR/transcripción real, telefonía, pagos, una réplica completa de grupos/comunidades ni todas las pantallas de WhatsApp. El motor de demo A no necesita esperar estos bloques. B1 puede priorizarse antes que el resto si la presentación exige diálogo con un trabajador.

En B5 no basta activar `WHATSAPP_ENABLED` en la instancia actual: el webhook normaliza como `live` y el transporte por defecto apunta a Graph. El arnés debe inyectar un `ChannelTransport` ficticio —la interfaz ya existe—, bloquear salida externa y etiquetar todos sus datos como sintéticos. Las capacidades/frecuencias/tamaños y ventana/plantillas del perfil de proveedor se fijarán desde documentación y versión explícitas; no se introducirán como supuestos en la demo A.

## 10. Matriz de pruebas y criterios de cierre

| Caso | Acción | Aceptación |
|---|---|---|
| T01 | Saludo, menú, precio y disponibilidad. | Mensaje y respuesta pertenecen al mismo cliente; respuesta usa catálogo real de la demo. |
| T02 | «Quiero 2 Completo italiano (demo) para retiro». | Un borrador con precios del servidor; no aparece en cocina antes de confirmación humana. |
| T03 | Delivery sin domicilio. | Faltante/revisión visible; no inventa dirección ni confirma. |
| T04 | Atención confirma; cocina prepara/listo; atención entrega. | Flujo y permisos del Copiloto intactos; el simulador no impone estados. |
| T05 | Tres clientes concurrentes y más de una página de historial. | Conversaciones, respuestas y pedidos separados, sin omitir mensajes por paginación. |
| T06 | Se pierde ACK; reinicio y reintento idéntico de un pedido válido. | Mismo ID/payload; un evento, un mensaje entrante, un borrador y una salida; un mensaje saliente si se despacha. |
| T07 | Reutilizar ID con otro texto; después enviar voluntariamente el mismo texto como un mensaje nuevo. | Conflicto visible para el primero; nuevo ID y evento para el envío voluntario. El menú Reenviar pertenece a B. |
| T08 | Pausa global y toma humana durante procesamiento. | Entrada conservada; no se despacha respuesta obsoleta ni revive al reactivar. |
| T09 | Alergia, modificación especial, reclamo, cancelación y solicitud de persona. | Derivación; no modifica automáticamente pedidos confirmados. |
| T10 | Producto desconocido/agotado, precio o actor manipulados. | Sin pedido inválido, precios falsos ni escalada de permisos. |
| T11 | Imagen, audio, documento, sticker, contacto y ubicación. | A: tarjeta local + aviso humano; B: metadata real según contrato. Nunca afirmar interpretación automática ausente. |
| T12 | API caída, token vencido, reconexión y reinicio del simulador. | Texto e intentos conservados; recuperación sin duplicar ni guardar credenciales. |
| T13 | Respuestas/recibos repetidos, antiguos o fuera de orden. | Correlación por ID, sin burbujas duplicadas ni lectura atribuida falsamente. |
| T14 | Asistente detenido/salida inválida; comparar reglas y proveedor remoto con presupuesto cero. | Fallos: error/revisión visibles y entrada conservada. Con presupuesto remoto cero, las reglas siguen funcionando; una llamada remota queda bloqueada y deriva sin consumir al proveedor. |
| T15 | Sesión de cocina intenta usar rutas de atención. | Rechazo; el simulador no elude roles mediante cabeceras ni acceso a DB. |
| T16 | HTML/SQL malicioso, enlaces, archivos no permitidos y nombres con rutas. | Texto inerte, archivos acotados, sin ejecución, navegación externa automática ni lectura arbitraria de disco. |
| T17 | Texto vacío, Unicode, 10.000/10.001 caracteres y cuerpo HTTP excedido. | Límites propios y de Copiloto diferenciados; errores comprensibles sin falso estado de envío. |
| T18 | Cita, reacción, editar/eliminar y respuesta «sí» aislada. | A: alcance local/no soporte explícito; B: comportamiento validado por sus nuevos contratos/contexto. |
| T19 · B | Respuesta humana desde la ventana del Copiloto. | Una salida con autoría y entrega simulada observable; ninguna sugerencia privada se filtra al cliente. |
| T20 · B | HMAC incorrecto, teléfono ajeno, callback anticipado, timeout y caída después del commit. | Rechazo/recuperación esperados y cero solicitudes a proveedores externos. |

Cerrar A cuando M0–M7 estén entregados y los casos aplicables pasen sin omisiones, con sus alcances A/B indicados. Una lista de pantallas o botones no acredita integración: cada caso debe guardar resultado esperado/observado, SHA del simulador/Copiloto, IDs de correlación y limpieza de recursos propios.

Objetivos de demostración, por medir en el PC elegido: entrada visible en Copiloto en hasta **6 segundos**, considerando su polling actual de 5 segundos más un margen; respuesta visible en el simulador dentro de los **2 segundos posteriores a su despacho**, con su polling de un segundo; sin bloqueos de UI; reinicio recupera la campaña y no duplica operaciones. Usar reglas locales y sin fallos inyectados para medir estos objetivos. Son criterios propuestos, no mediciones ya obtenidas; reducir el polling del Copiloto sería una modificación adicional explícita.

## 11. Controles necesarios para la implementación

- Reglas locales y envíos reales deshabilitados en A. Cuenta de atención de demostración y PostgreSQL dedicado; el simulador no necesita credenciales de DB ni cuenta de Meta.
- Renderer aislado, sin Node; IPC con operaciones y destinos permitidos; validación de payload/origen; política CSP y bloqueo de navegación/popups externos.
- Token en memoria del proceso principal, renovación controlada y logout. No contraseña en argumentos CLI, LocalStorage, SQLite, fixtures, logs, capturas ni exportaciones.
- No proxy HTTP arbitrario: el puente sólo utiliza los endpoints necesarios y un origen loopback fijado para la demo. No modificar el origen con datos de un mensaje.
- Validar MIME/bytes/nombre/ruta; previews inertes, sin ejecutar archivos ni abrir ZIP. Los adjuntos no viajan como base64 en el endpoint de texto.
- Cola por conversación, backoff acotado y un solo coordinador; reintentos preservan ID/cuerpo/fecha. Un HTTP exitoso no sustituye la comprobación de estado de negocio.
- No llamar al LLM para fallos de transporte, checks, reacciones o controles de interfaz. Un modelo remoto requerirá configuración y presupuesto explícitos en el backend, fuera de la primera demo.
- Métricas/evidencia identificadas como simuladas. Reiniciar o exportar una campaña no manipula información operativa ni transforma datos sintéticos en evidencia de integración real.

## 12. Guion previsto de presentación y entregables

Guion de 5–7 minutos: abrir las dos ventanas → elegir cliente ficticio → pedir menú → enviar pedido completo → observar conversación y borrador en Copiloto → atención confirma → cocina prepara y marca listo → enviar archivo sintético y observar derivación → desconectar/reconectar → mostrar que el reintento no duplicó el pedido.

Entregables futuros de A: proyecto hermano independiente, ejecutable/portable x64 con manifest, configuración de ejemplo sin claves, base/fixtures sintéticos, campañas repetibles, instrucciones de arranque de ambas aplicaciones, matriz de resultados y capturas/video. La respuesta manual del trabajador sólo se añadirá al guion cuando B1 esté aceptado; la conversación incremental y recepción de media estructurada, después de B4/B2.

Para orientar M0 se consultó la [colección oficial de Meta en Postman](https://www.postman.com/meta/whatsapp-business-platform/overview), sus [ejemplos de recepción](https://www.postman.com/meta/whatsapp-business-platform/request/cy6hnq7/received-text-message), [componentes/contactos](https://www.postman.com/meta/whatsapp-business-platform/request/36ymkut/received-contact-messages) y [estado de envío](https://www.postman.com/meta/whatsapp-business-platform/request/yz68zhx/status-message-sent-user-initiated). Las páginas directas de Meta no fueron accesibles durante esta planificación y parte de Postman no expone todos los cuerpos sin sesión: los fixtures completos, límites y capacidades de versión se validarán al iniciar M0. No se utiliza el SDK archivado como garantía de comportamiento actual.
