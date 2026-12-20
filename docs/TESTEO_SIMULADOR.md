# Prueba conjunta de Copiloto y simulador

**Actualización del 10 de noviembre:** pedidos conversacionales y por emojis con confirmación del cliente, avisos de cocina y reparto, menú lateral fijo y mensajes desplegables. La limpieza inicial de la campaña quedó registrada en [verificación de limpieza](evidencias/respuestas-y-limpieza.json); después se realizaron nuevas pruebas y se conservó su historial. Ese reporte no describe una base vacía actualmente. Los [paquetes de aquella campaña](evidencias/respuestas-windows-manifest.json) y las evidencias anteriores son históricos; para usar la interfaz actual abrir los accesos desde fuentes.

Campaña prevista: **10 de noviembre de 2026**, America/Santiago. Responsable: Boris. Todos los contactos, mensajes y pedidos de esta campaña son ficticios. El simulador de escritorio vive en la carpeta hermana `Simulador_WhatsApp`; el backend usado por ambas ventanas pertenece al proyecto `Copiloto_digital`.

## Navegación de Atención

**Flujo actual de pedidos:** antes de crear un nuevo pedido conversacional, el cliente declara si tiene alergias o intolerancias. Copiloto excluye coincidencias del catálogo, recalcula y solicita confirmar el pedido corregido. También registra [exclusiones sencillas](PERSONALIZACION_PEDIDOS.md), como «sin tomate», como indicaciones por producto. Atención revisa ingredientes y contaminación cruzada cuando hay alergias antes de enviarlo a cocina. Consultar [Alergias en pedidos](ALERGIAS_PEDIDOS.md). Las campañas anteriores documentadas más abajo corresponden al comportamiento previo; la regresión actual reúne 14 recorridos con ambas ventanas.

Atención se divide en pestañas superiores: **Pedidos**, **Conversaciones**, **Plataformas**, **Revisiones** e **Historial**. La cabecera, las pestañas y el filtro permanecen visibles; cada sección tiene su propio desplazamiento. Los pedidos rechazados y cancelados están en Historial. En Conversaciones, la bandeja de clientes y los mensajes se desplazan por separado. En ventanas estrechas se apilan ambos paneles.

Cambiar de pestaña o visitar otra sección conserva el pedido y la respuesta que se estén editando. Las flechas izquierda/derecha, Inicio y Fin permiten seleccionar pestañas con el teclado. La regresión actual verifica **12 recorridos** con ambas aplicaciones, incluidos tres tamaños de ventana, conservación de borradores y scroll independiente. [Evidencia de pestañas de Atención](evidencias/pestanas-atencion.json).

## Perfil de demostración

La carta actual de demostración está enfocada en sushi: rolls, handrolls, entradas y promociones de 20, 30 y 50 piezas. La [guía de catálogo](CATALOGO_SUSHI.md) explica cómo editarla y administrarla. Los ejemplos anteriores con completos y las cifras de sus pedidos se conservan como evidencia histórica; los productos originales ajenos a sushi se archivan sin borrar sus pedidos.

| Componente | Perfil |
|---|---|
| API | `http://127.0.0.1:3002`, exclusivamente loopback |
| PostgreSQL | `copiloto_simulador_demo`, dentro del PostgreSQL local del proyecto en puerto 55432 |
| Archivo privado | `.env.demo`, ignorado por Git; no sustituye `.env` |
| Cuentas | `demo_atencion`, `demo_cocina`, `demo_admin`; claves aleatorias en `.env.demo` |
| Asistente | Reglas locales, sin llamadas a OpenAI |
| Canales | Ingreso y despacho `simulated`; proveedores y trabajadores automáticos externos desactivados |

La preparación comprueba el nombre y la marca de propiedad de la base. Si encuentra una base con el mismo nombre sin la marca del simulador, se detiene. No borra bases, cambia contraseñas operativas ni sobrescribe un `.env.demo` existente. La semilla es idempotente y conserva cambios anteriores en productos ya existentes.

## Preparar una vez o después de actualizar

Desde la raíz de `Copiloto_digital`, con dependencias instaladas y Docker Desktop activo:

```powershell
docker compose up -d --wait postgres
pnpm.cmd build
node scripts/demo-prepare.mjs
```

El último comando aplica migraciones y catálogo ficticio **sólo en la base del simulador** y crea sus cuentas. Si ya existen, verifica que coincidan con las claves privadas y no las cambia. No se imprimen claves ni cadenas PostgreSQL.

Para consultar las claves localmente, abrir `notepad.exe .env.demo`. Introducir la clave necesaria en la pantalla de acceso de cada aplicación. No enviar este archivo por chat, subirlo a GitHub ni incluirlo en capturas. El escritorio sólo necesita la dirección API y una sesión de atención; no recibe credenciales PostgreSQL.

## Iniciar la sesión de mañana

Terminal 1, en `Copiloto_digital`:

```powershell
docker compose up -d --wait postgres
node scripts/demo-start.mjs
```

La API informa su dirección al quedar disponible. No iniciar otro backend en el mismo puerto. `Ctrl+C` detiene únicamente el proceso API creado por ese comando y conserva datos.

Terminal 2, comprobar disponibilidad sin crear un pedido:

```powershell
node scripts/demo-status.mjs --check-only
```

Para ejecutar además un pedido completo de texto, reintento idempotente y respuesta simulada:

```powershell
node scripts/demo-status.mjs
```

El reporte completo queda en `tmp/demo-readiness.json` y la consulta sin pedido en `tmp/demo-readiness-check-only.json`, sin credenciales. El chequeo completo crea un cliente/conversación/pedido ficticios con namespace propio, no los mezcla con otros clientes de la presentación. Repetir la campaña genera otra identidad; dentro de cada ejecución repite el mismo evento y despacho para verificar que no duplique mensajes o pedidos. Estos registros permanecen en la base demo para revisión; no se borra evidencia automáticamente.

Terminal 3, abrir la ventana del Copiloto de demostración:

```powershell
node scripts/demo-desktop.mjs
```

Este comando compila el renderer con API 3002 dentro de una carpeta nueva `tmp/demo-desktop/<id>/app`, conserva el `dist` habitual y usa un perfil Electron separado persistente en `tmp/demo-desktop/profile`. Cerrar/reabrir con el mismo comando conserva el perfil demo. `--build-only` prepara los archivos sin abrir la ventana y registra sus rutas en `tmp/demo-desktop/latest.json`, para las pruebas automatizadas.

Abrir el simulador desde su carpeta. El paquete histórico del Copiloto que apunta al puerto 3001 no representa esta API. Verificar la dirección visible en ambas pantallas antes de iniciar sesión. Ingresar en atención con la cuenta `demo_atencion`.

## Guion de aceptación

1. Elegir uno de los tres clientes ficticios del simulador y enviar «menú». El mensaje aparece en la conversación de Copiloto y la respuesta automática despachada vuelve al chat correcto.
2. Enviar «Quiero 2 Completo italiano (demo) para retiro». Revisar un borrador de **5.600 CLP**, con precios calculados por Copiloto. Todavía no debe aparecer en cocina.
3. Atención confirma el pedido. Al recibir el dinero, pulsa **Pagado** desde **Atención → Pedidos → Cobro y entrega**. Entonces el cliente recibe su puesto en la fila y Cocina puede iniciar la preparación. Cuando Cocina marque listo, Atención registra **Enviar a reparto** para delivery y luego **Marcar entregado**.
4. Seleccionar otro cliente y comprobar que sus mensajes, respuestas y pedidos no se mezclan.
5. Enviar un fixture de imagen/audio/documento/sticker/ubicación/contacto. Mientras el conector no tenga contrato multimedia, se conserva un aviso que requiere revisión humana: la tarjeta local no demuestra OCR, transcripción ni lectura automática de archivos.
6. Tomar una conversación o pausar el asistente. Una respuesta privada sugerida no debe aparecer como entregada al cliente. Reactivar no debe revivir una respuesta obsoleta.
7. Detener la API y enviar texto. El simulador debe conservar la operación pendiente. Reiniciar API y reintentar con el mismo ID; comprobar un único mensaje entrante, un único borrador y como máximo una respuesta despachada.
8. Cerrar y volver a abrir el simulador. Su campaña e intentos deben conservarse; la contraseña y el Bearer no deben persistir.

El editor de respuesta humana ya está implementado y probado: Atención → conversación → **Ver mensajes** → **Tomar conversación** → **Respuesta simulada** → **Enviar respuesta simulada**. La entrega se permite sólo en chats WhatsApp con eventos exclusivamente simulados y modo humano. Un reintento conserva autoría/identidad y no entrega otra respuesta. No se usa esta acción para un chat real ni como confirmación de pedido.

El tratamiento estructurado de adjuntos sigue pendiente: los seis fixtures muestran tarjetas locales y un aviso de revisión al Copiloto. Los checks del simulador no confirman lectura de una cuenta WhatsApp real. El asistente conserva durante 30 minutos un pedido pendiente por conversación: admite plurales, aclaraciones de cantidad, retiro/delivery y dirección. «Unas papas» pide una cantidad explícita; repetir «3 bebidas de 350 ml» actualiza esa línea sin sumar otras tres. Una solicitud nueva completa reemplaza el carrito pendiente; un pedido creado conserva confirmación humana. Referencias generales como «sí», «lo mismo» y cambios a pedidos ya confirmados siguen requiriendo revisión.

La corrección se comprobó con los mensajes reportados y reinicio/reintentos en una base aislada: [evidencia de pedidos conversacionales](evidencias/pedidos-conversacionales.json). La base demo recibió la migración 008 sin borrar el historial.

Se añadió una regresión para «quuero do hanrroll vegetarianos, 2 de pollo, 3 completos italianos y 7 bebidas, ademas cada orden con su porcion de papas para delivery». Reconoce dos handrolls vegetarianos y dos de pollo por la familia explícita anterior, tres completos y siete bebidas cuando existe una sola presentación en catálogo. Pregunta el **total de porciones de papas** y la dirección; «cada orden» no fija una cantidad. Con «7 papas para delivery a Calle Ficticia 123», el catálogo ficticio actual produce un único borrador de **47.900 CLP**. Seleccionar el producto «Handroll vegetariano» no equivale a declarar una restricción alimentaria: alergias, restricciones y modificaciones siguen requiriendo atención.

Un fallo anterior puede haber dejado el chat en modo humano: corregir el texto por sí solo no reactiva ese modo. En este incidente se reactivó únicamente la conversación simulada afectada, comprobando que no tenía personal asignado ni actividad posterior; no se reprocesaron mensajes antiguos ni se borró historial. Para repetir, enviar un mensaje nuevo. Una conversación tomada deliberadamente por personal debe reactivarse desde Copiloto. Evidencia local: [errores de escritura y reactivación](evidencias/pedido-errores-escritura.json), **119 pruebas de API y 116 comprobaciones PostgreSQL**, sin fallos ni omisiones. La API demo se reinició con la corrección y pasó disponibilidad, autenticación y catálogo sin generar pedidos adicionales.

## Avisos de avance y pedidos con emojis

Los cambios de estado generan mensajes locales para el chat vinculado al pedido: confirmado y pendiente de pago, pago confirmado y puesto en la fila, en preparación, listo para retirar o esperando repartidor, en reparto y entregado. Cancelaciones y rechazos también generan un aviso. La posición corresponde a los pedidos **confirmados y pagados que aún no comenzaron a prepararse**, en orden de confirmación de pago. Los pedidos simulados y operativos tienen filas separadas, y la posición también aparece en la tarjeta de Cocina.

**Enviar a reparto** registra la salida del repartidor. Un pedido para retiro pasa de Listo a Entregado. Solo el rol Atención puede registrar el pago. El historial muestra quién confirmó la recepción y cuándo. En Cocina, **Iniciar preparación** permanece deshabilitado mientras el pago esté pendiente.

Cada aviso y su registro se guardan en la misma transacción del cambio de pedido: si falla el mensaje, no se confirma el cambio; repetir la misma operación no duplica los avisos. El simulador recibe estos mensajes en su actualización habitual, incluso sin escribir un nuevo mensaje. No necesita activar el worker ni modificar su instalador. Pausa global y conversaciones en modo humano suprimen los avisos automáticos. Reactivar no reproduce una cola de estados antiguos; un cambio posterior puede comunicar el estado actual. Este mecanismo sólo entrega mensajes en conversaciones exclusivamente **simuladas**; no acredita envíos reales a Meta ni seguimiento GPS.

Probar «2 🌭 y 1 🍟 y 3 🥤 para retiro»: propone **2 completos italianos, 1 porción de papas y 3 bebidas**, total **11.700 CLP** con el catálogo ficticio actual. Pide **«sí, confirmo»** antes de crear un borrador. Después, Atención conserva la confirmación para cocina. También admite emojis repetidos y cantidades con dígitos como `2️⃣`. 🌭 identifica completos, 🍟 papas, 🥤 bebidas y 💧 agua, siempre según el catálogo; 🍣 pide la variedad si hay varios handrolls. 🥪, 🍔, 🍕, 🥟 y 🌯 sólo proponen productos de sus familias presentes en la carta; si no hay una correspondencia, piden nombre y cantidad. No inventan productos para una figura.

Si faltan cantidad, modalidad o dirección, primero solicita esos datos y después la confirmación de la propuesta. «No» descarta la interpretación; un 👍 aislado no autoriza crear el borrador. Consultar el menú conserva la propuesta pendiente. El contexto vence en 30 minutos y no se comparte entre clientes. Alergias, modificaciones e instrucciones maliciosas conservan la revisión humana. Precios y disponibilidad se vuelven a verificar con el catálogo del servidor al crear el borrador.

Regresión de ambas ventanas con base y perfiles independientes:

```powershell
pnpm.cmd build
node tests/e2e/order-progress-simulator.mjs
```

Requiere la carpeta hermana del simulador con sus dependencias y build, PostgreSQL y `.env.demo` preparado. Crea y elimina únicamente su propia base temporal; no modifica el historial demo del usuario. Los resultados quedan en `tmp/progress-simulator-e2e/<id>/report.json`.

Validación de esta actualización: **173 pruebas unitarias** (25 contratos, 126 API y 22 escritorio), **125 comprobaciones PostgreSQL** y **8 casos con ambas ventanas**, todos aprobados y sin omisiones. Tipos/build aprobados. La migración 009 se aplicó sólo a las bases demo/pruebas y la API demo se reinició; no se borró historial ni se publicaron cambios en GitHub. Para ver la columna y el botón nuevos, cerrar Copiloto y abrirlo otra vez con `02-Abrir-Copiloto.cmd`; el simulador ya instalado recibe los avisos mediante su sincronización normal. [Evidencia y huellas de código](evidencias/avisos-pedido-y-emojis.json).

## Retomar una conversación automática

`📍retiro` identifica la modalidad, no un producto. El caso «2 🌭, 2 🍟 y 2🥤 📍retiro» propone tres líneas por **13.000 CLP** con el catálogo inicial. Admite la aclaración «solo era para referenciar el pedido a retiro» y responde a «tomaron entonces mi pedido» recordando que aún falta confirmar, sin pasar innecesariamente a modo humano. «Sip» sirve como afirmación sólo cuando hay una propuesta completa esperando confirmación.

Al pulsar **Reactivar conversación** en un chat exclusivamente simulado, el backend emite un mensaje local y recupera una propuesta no atendida de los últimos 30 minutos. Conserva el carrito durante una derivación no crítica y puede reconstruir uno que una versión anterior descartó; refleja las aclaraciones seguras recibidas mientras atendía el personal. Antes de crear un borrador exige una **confirmación nueva del cliente**. No reprocesa eventos, no crea un pedido al reactivar ni revive respuestas de un ciclo anterior. Repetir la solicitud de reactivación no duplica el mensaje.

No recupera propuestas vencidas, productos desconocidos o agotados, solicitudes con alergias/restricciones ni un pedido que ya se creó. En esos casos pide un mensaje nuevo para continuar. La pausa global suprime el aviso, y las conversaciones reales/manuales no reciben esta entrega simulada. La recuperación utiliza reglas locales y catálogo vigente, sin llamar a un LLM remoto ni aumentar sus reservas.

Validación: **128 pruebas de API**, **133 comprobaciones PostgreSQL** sin fallos ni omisiones y **10 casos con ambas ventanas**. Las pruebas cubren el texto reportado, confirmación posterior, reactivaciones concurrentes, persistencia tras reiniciar el servicio, vencimiento, alergias, disponibilidad e independencia entre clientes. No requiere migración adicional a la 009. [Evidencia de reactivación](evidencias/recuperacion-conversacion.json).

## Menú fijo y mensajes desplegables

El menú lateral ocupa la altura de la ventana y conserva navegación, usuario y cierre de sesión visibles. El panel derecho concentra el desplazamiento; el historial ya no tiene una segunda barra vertical dentro de la página. En cada conversación hay secciones desplegables para **Historial de mensajes**, **Respuesta humana al cliente virtual** y **Respuestas preparadas**, con contadores donde corresponde. El historial se abre inicialmente; la respuesta humana se abre al tomar la conversación o recuperar un borrador. Plegar una sección y cerrar/reabrir el panel conservan el texto en edición durante la sesión. Las secciones admiten teclado y las actualizaciones periódicas no las despliegan de nuevo.

La regresión de ambas ventanas pasó **9 casos**; incluye desplazamiento a **920×650, 1280×850 y 1600×900**, menú inmóvil, cierre de sesión visible, apertura/cierre con teclado y conservación del borrador tras sincronizar. Tipos y build del escritorio aprobados. No se modificaron los datos del usuario. Reabrir Copiloto con `02-Abrir-Copiloto.cmd` para cargar la interfaz nueva. [Evidencia de interfaz](evidencias/interfaz-panel-fijo.json).

## Validación histórica de la primera versión

Copiloto: **153 unitarias y 111 comprobaciones PostgreSQL**, tipos/build aprobados y cero omisiones. Simulador: **6 pruebas de almacenamiento/bridge**, tipos/build y ejecución desde la carpeta independiente aprobados. El ejecutable Windows empaquetado pasó **10 recorridos con las dos ventanas reales**, incluidos confirmación/cocina/entrega, respuesta humana, seis adjuntos a revisión, pérdida del acuse, desconexión, texto malicioso y reapertura. Auditorías completa y de producción del simulador: **cero avisos**.

El portable final también se ejecutó: extracción, creación de perfil SQLite, login, mensaje de menú y respuesta aprobados. El instalador se generó con SHA-256 verificado; su instalación en otro Windows continúa pendiente. Las regresiones se incluyen en el simulador mediante `pnpm.cmd test:system` y `pnpm.cmd test:portable`; requieren API demo activa y el escritorio demo preparado con `node scripts/demo-desktop.mjs --build-only`.

La [evidencia consolidada](evidencias/simulador-integrado.json) identifica los archivos de código, resultados y paquetes. El desarrollo es local; el reporte conserva el commit base y las huellas de los archivos modificados, sin afirmar que esos cambios ya están publicados en GitHub. La prueba de esta PC no sustituye una instalación en otra máquina.

En la carpeta hermana se incluyen accesos `01-Iniciar-API.cmd`, `02-Abrir-Copiloto.cmd` y `03-Abrir-Simulador.cmd`, además del instalador y portable bajo `release/`. La API de la campaña puede seguir activa; comprobar con `demo-status.mjs --check-only` antes de iniciar otra instancia.

## Registrar resultados y resolver problemas

Si un acceso deja Electron ejecutándose pero no muestra ventana, revisar el lanzador: las aplicaciones gráficas deben iniciarse con `windowsHide: false`. Se corrigieron `scripts/demo-desktop.mjs` y `Simulador_WhatsApp/scripts/start.mjs`; el simulador además elimina la bandera de ocultación usada por pruebas. Se verificaron ambos accesos `.cmd` con ventanas visibles y API disponible. La aceptación de arranque debe ejecutar los accesos entregados al usuario, además de las pruebas que abren Electron directamente.

Guardar fecha/hora local, SHA del Copiloto y simulador, versión del paquete, caso, resultado esperado/observado y captura redactada. Confirmar primero `/ready`, después el flujo de mensajes: una API disponible no prueba por sí sola que un pedido se procesó.

Si PostgreSQL no conecta, comprobar Docker y el puerto 55432. Si API no inicia, comprobar build, migraciones y puerto 3002. Si cambió una clave demo manualmente o la cuenta está inactiva, la preparación se detiene sin restablecerla: revisar privadamente el archivo y los registros antes de continuar. Para repetir con catálogo modificado, restaurar deliberadamente sus valores en la interfaz de la base demo; la preparación no los sobreescribe.

No usar `docker compose down -v`, borrar la base ni copiar `.env.example` sobre `.env` para resolver un fallo. El cierre de esta campaña acredita el entorno local de demostración; no acredita conexión real con Meta/WhatsApp, recepción desde teléfonos externos, servidor HTTPS ni una instalación limpia en otro PC.
