# Piloto, operación y demostración — tramo 2

Responsable: **Boris Baier**. Preparado el **2 de noviembre de 2026** para C2.1, C2.6 y C2.8 del [plan de cierre](historial/PLAN_CIERRE_BORIS_DOS_TRAMOS.md). Describe las herramientas disponibles y el trabajo de campo por ejecutar. Este manual no registra un piloto realizado ni acredita recepción, aceptación o entrega en proveedores externos.

Usar junto con [instalación en PC nuevo](../README.md), [operación y respaldos](OPERACION_CIERRE.md) y [activación de canales](ACTIVACION_CANALES.md). Los secretos pertenecen al backend; no se distribuye su `.env` al escritorio.

## 1. Uso de trazabilidad en el escritorio

Ingresar con rol **atención** o **administración**. Cocina sólo realiza las acciones de su rol y no tiene acceso a conversaciones ni a Métricas.

### Asociar un pedido con su conversación

1. En **Atención**, usar **Actualizar** si acaba de llegar una conversación.
2. Seleccionar **+ Nuevo pedido** y elegir el **Canal** de origen.
3. En **Conversación de origen (opcional)**, seleccionar al cliente correspondiente. Sólo se ofrecen conversaciones del canal elegido. Cambiar el canal borra la selección para evitar asociaciones incompatibles.
4. Completar productos, cantidades, entrega y observaciones; **Guardar borrador**.
5. Revisar total y disponibilidad antes de confirmar. Al editar el borrador se conservan canal, referencia externa y conversación originales.

Si no hay conversación asociable, dejar **Sin conversación vinculada** y anotar el motivo en la observación de la muestra. No elegir otra conversación sólo para completar el campo. La vinculación en el editor corresponde a la creación; no existe un control para cambiar después el origen de un pedido.

Un pedido de marketplace importado automáticamente conserva su identificación externa. Revisar el importe original y los productos antes de confirmarlo para cocina. **Ingreso automático**, **aceptación comercial en plataforma**, **confirmación interna**, **listo en cocina** y **entrega** son estados diferentes. Una acción interna no prueba el cambio externo.

### Evaluar una respuesta útil

1. Abrir **Ver mensajes** en la conversación.
2. Leer la consulta entrante y la respuesta registrada. Evaluar si responde a lo solicitado con información suficiente; un saludo o un mensaje de recepción por sí solos no bastan.
3. En **Respuesta útil para consulta #…**, seleccionar el registro saliente pertinente y pulsar **Marcar respuesta útil**. Sólo se ofrecen salidas de la misma conversación posteriores o simultáneas a la consulta según el registro local; la API valida la cronología al guardar.
4. Comprobar **Respuesta útil evaluada**. La API conserva respuesta seleccionada, usuario evaluador y momento de evaluación. Una evaluación guardada no se sustituye desde la interfaz.

Si no existe una salida registrada o no resuelve la consulta, conservarla **sin medir**. **Copiar respuesta** sólo copia una sugerencia: no envía al cliente ni genera por sí solo un registro de salida. No evaluar una respuesta diferente para cubrir esa ausencia. La fecha de respuesta útil es la del registro saliente, no la hora en que el trabajador hace la evaluación, y no certifica entrega externa.

### Conciliar una operación externa incierta

Sólo **administración** puede realizar esta operación. Primero verificar el estado en la plataforma y conservar una referencia de evidencia redactada.

1. En **Pedidos recibidos de plataformas**, abrir **Ver operaciones externas**.
2. Para una operación `uncertain`, pulsar **Conciliar resultado verificado**. Las operaciones `pending` o `sending` todavía no permiten conciliación; revisar su evolución antes de actuar.
3. Elegir el **Estado verificado en plataforma**, indicar si la acción **se aplicó** y escribir evidencia de 10 a 1000 caracteres, sin secretos ni datos personales.
4. Confirmar **Verifiqué el estado en el proveedor y la evidencia indicada** y **Guardar conciliación**. Si se declara aplicada una aceptación, el estado comprobado debe ser aceptado; para un rechazo, rechazado. Un pedido cancelado externamente no puede reactivarse mediante esta operación.
5. Revisar estado e historial operativo. La conciliación registra lo comprobado, **no reenvía** la acción. No pulsar una ejecución posterior sin verificar que sea necesaria y autorizada.

Si falta evidencia, usar **Volver sin conciliar** y conservar la incidencia abierta. Atención puede revisar el aviso, pero no ve el formulario de conciliación. El registro guarda el usuario administrador y la evidencia; no convierte una declaración del operador en un callback certificado del proveedor.

### Consultar y exportar Métricas

1. Abrir **Métricas**. La primera consulta usa **Operación · excluye simulaciones**, sin límites de fecha.
2. Elegir **Desde**, **Hasta (exclusivo)** y **Alcance de los datos**; pulsar **Consultar métricas**. Las entradas se interpretan en la hora local del PC y se convierten a ISO para la API. Revisar el período y el alcance **aplicados** que aparecen bajo el formulario.
3. Revisar consultas entrantes, evaluadas, sin medir y cobertura junto con mediana y porcentaje estrictamente menor a 60 segundos. **60 segundos exactos no cumplen** ese último indicador.
4. Revisar ingreso automático y actividad del asistente por separado. Respuesta preparada, aceptación del proveedor y estado externo entregado/leído no equivalen a consulta resuelta automáticamente.
5. Pulsar **Exportar métricas CSV**. Se exporta la última consulta aplicada, no los valores del formulario que todavía no se hayan consultado. El CSV contiene agregados, período, alcance y notas; conserva **Sin medir** y los denominadores. Se utiliza separador `;` y codificación UTF-8 con marca BOM.

Los alcances son `operational`, `simulated` y `all`. El filtro operativo excluye conversaciones asociadas a simulaciones y pedidos vinculados con sandbox o eventos simulados; puede incluir captura manual y contingencias. **No identifica por sí solo un piloto real**. Las conversaciones humanas actuales son una cola global del momento de consulta, independiente de las fechas seleccionadas.

## 2. Seis indicadores y fuentes

| Indicador               | Qué registrar y cómo informar                                                                                                                     | Fuente y límite                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Respuesta útil**   | Mediana en segundos; porcentaje `< 60 s`; consultas evaluadas / entrantes; consultas sin medir.                                                   | Parejas de mensajes evaluadas por personal, UI/API y `metricsSnapshot.usefulResponse`. Tiempo entre registros locales; utilidad humana y entrega externa son verificaciones distintas.                                                                                                |
| **2. Automatización**   | Separar consultas resueltas sin intervención / consultas observadas y pedidos ingresados sin transcripción / pedidos observados.                  | Observación del personal: `autoResolvedQueries / queries` y `autoEnteredOrders / orders`. Los contadores de eventos y respuestas preparadas de Métricas ayudan a conciliar, pero no certifican resolución. La confirmación humana para cocina no vuelve manual un ingreso automático. |
| **3. Errores**          | Casos con al menos un error / casos observados. Conservar aparte defecto, impacto, causa y corrección.                                            | `casesWithErrors / cases` más bitácora redactada. Varios errores en un caso cuentan como un caso con error; los detalles se registran por separado.                                                                                                                                   |
| **4. Tiempo ahorrado**  | Minutos por caso de línea base menos minutos por caso con sistema; acompañar tamaños de ambas muestras y comparabilidad. Puede resultar negativo. | `baseline.minutes / baseline.cases` frente a `observed.minutes / observed.cases`. Sin línea base comparable se informa **sin medir**; no extrapolar a horas mensuales.                                                                                                                |
| **5. Facilidad de uso** | Número de respuestas y promedio de escala 1–5, con tareas completadas y ayuda requerida en la bitácora.                                           | `easeScores`, una respuesta por participante según el protocolo fijado. Escala sugerida: 1 muy difícil, 5 muy fácil. Sin respuestas, promedio **sin medir**.                                                                                                                          |
| **6. Costo**            | Importe CLP del período, alcance y respaldo; distinguir observado de estimado.                                                                    | `cost: {currency: 'CLP', amount, kind, reference}` o `null`. Conservar facturas/cotizaciones de forma privada. Tokens y reservas no son facturación ni acreditan costo cero; no calcular ROI automáticamente.                                                                         |

La herramienta calcula proporciones sólo cuando el denominador es positivo. **Cero observado** y **sin medir** se distinguen: `0` requiere una observación real; `null` corresponde a ausencia de línea base o costo, y `[]` a ausencia de encuestas. Los conteos obligatorios no admiten `null`: si no se levantaron, completar la observación antes de registrar la muestra.

El snapshot de API corresponde al período completo y al alcance solicitado, no filtra una lista individual de participantes/casos. Evitar actividad ajena durante la ventana o documentar su alcance. `context: synthetic` captura métricas con `scope=all`; usar una base de demostración separada para que no incluya operación real. `context: restaurant` usa `scope=operational`; aun así, Boris debe verificar la procedencia real y la muestra.

## 3. Ejecutar el piloto con personal del local

La observación y su registro quedan a cargo de **Boris**. El personal participa como usuario del negocio. Una prueba entre desarrolladores o compañeros se clasifica como ensayo sintético.

| Paso | Trabajo de Boris                                                                                                                                                                                                                      | Evidencia de cierre                                                                                                                                                                                        |
| ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | Fijar SHA, paquete, local, participantes, franja, tamaño objetivo, reglas de inclusión/exclusión y unidad de caso antes de medir. Incluir WhatsApp, Uber Eats y PedidosYa según el alcance ampliado.                                  | Acta de inicio; accesos y pruebas externas por canal completados conforme a la guía de activación. Si falta un canal obligatorio, el piloto es parcial y se declara esa limitación.                        |
|    2 | Definir inicio/fin de cada tarea y el criterio de error/consulta resuelta. Fijar la misma pregunta de facilidad para todos. No ajustar definiciones para mejorar el resultado.                                                        | Protocolo breve con ejemplos y tareas: FAQ, borrador, agotados/precios, petición especial, duplicado, cancelación y desconexión. Las fallas inducidas sólo se prueban en un entorno controlado autorizado. |
|    3 | Medir la línea base manual sobre demanda comparable: tipo de consulta, mezcla de canales, volumen y experiencia del personal. Registrar casos y minutos; separar pausas no atribuibles al proceso según el protocolo.                 | Bitácora de línea base, conteos y tiempos. Si no es comparable, registrar `comparable: false` y explicar la causa. No llamar ahorro a una comparación incompleta.                                          |
|    4 | Observar el período con sistema, sin sustituir al operador. Registrar cada caso elegible, tiempo, canal, ingreso manual/automático, resolución con/sin ayuda y errores. Conciliar el mismo pedido externo para no contarlo dos veces. | Bitácora privada con referencia redactada, resultado y minutos. Registrar desviaciones y contingencias; no excluir fallas del denominador por conveniencia.                                                |
|    5 | Evaluar consultas/respuestas útiles en el escritorio; obtener encuestas y respaldo de costo. Consultar Métricas con las mismas fechas y revisar cobertura.                                                                            | CSV de Métricas y observación completada. Declarar faltantes de respuesta útil, encuestas, baseline o costo sin sustituirlos por ceros.                                                                    |
|    6 | Registrar la muestra mediante `pilot:report`, exportar JSON y CSV, revisar defectos y conservar originales privados.                                                                                                                  | ID de muestra, período, SHA y huellas de archivos; defectos por prioridad, correcciones y regresiones afectadas. No sumar muestras superpuestas.                                                           |
|    7 | Repetir los controles afectados tras corregir. Revisar el criterio de salida del tramo 2 antes de promover el candidato.                                                                                                              | Cero defectos críticos abiertos y aceptación documentada de operación, canales, instalación y piloto. Un porcentaje o una demo no sustituyen estos controles.                                              |

La bitácora mínima por caso contiene: código sin datos personales, fecha/hora, canal/entorno, tarea, referencia de conversación/pedido redactada, inicio/fin o minutos, modo de ingreso, intervención humana, error y resultado. La encuesta contiene código de participante, tareas realizadas, ayuda requerida, valoración 1–5 y comentario. No incluir teléfonos, domicilios, payloads completos ni secretos en Git.

## 4. Registrar y exportar la muestra

Ejecutar desde la raíz del proyecto con dependencias instaladas, migraciones aplicadas hasta `007_marketplace_reconciliation.sql` y API activa. La plantilla se genera sin conectarse a la API. `record`, `list` y `export` requieren usuario de atención o administración; cocina no está autorizada.

```powershell
# Crear una plantilla para observación real; usar otro nombre si ya existe.
pnpm.cmd pilot:report template --context restaurant --output tmp/pilot/observacion-local.json
notepad.exe tmp/pilot/observacion-local.json
```

Para ensayo usar `--context synthetic`. **No registrar la plantilla intacta**: sus ceros, ventana de una hora y nombre inicial son campos por completar, no resultados. Completar:

| Campo del JSON    | Valor que debe ingresar Boris                                                                                                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idempotencyKey`  | Conservar el UUID generado para reintentar exactamente la misma muestra. Una muestra nueva necesita otro UUID.                                                                                        |
| `name`, `context` | Nombre descriptivo sin datos personales y `restaurant` o `synthetic`.                                                                                                                                 |
| `from`, `to`      | Instantes ISO 8601 con zona explícita (`Z` o desfase), inicio anterior al fin; el fin es exclusivo.                                                                                                   |
| `observed`        | `cases`, `minutes`, `queries`, `autoResolvedQueries`, `orders`, `autoEnteredOrders`, `casesWithErrors` levantados en la observación. Los numeradores no pueden superar sus respectivos denominadores. |
| `baseline`        | `{ "cases": n, "minutes": m }` sólo si se midió; en otro caso `null`. Reemplazar `n`/`m` por números en el archivo, no por texto.                                                                     |
| `comparable`      | `true` sólo con muestras positivas y comparables de línea base y sistema; de otro modo `false`.                                                                                                       |
| `easeScores`      | Enteros de 1 a 5 de las encuestas; `[]` si todavía no hay respuestas.                                                                                                                                 |
| `cost`            | Objeto con `currency: "CLP"`, `amount`, `kind: "observed"` o `"estimated"` y `reference`; `null` si no se dispone de costo. No usar una credencial o URL privada como referencia.                     |
| `notes`           | Máximo 1000 caracteres: método, comparabilidad, incidencias, datos sin medir y limitaciones; sólo referencias redactadas.                                                                             |

Los conteos son enteros no negativos; minutos puede contener decimales. Un registro con datos fuera del contrato se rechaza. La muestra registrada conserva la observación y un snapshot de métricas; ambos son consultables sin que ello constituya validación independiente de lo declarado por el personal.

Después de completar y revisar el archivo, usar una terminal privada. Este ejemplo funciona con Windows PowerShell y solicita la contraseña sin escribirla como literal en el historial. Cambiar el origen si el backend está en un servidor central:

```powershell
$pilotCredential = Get-Credential -UserName 'atencion' -Message 'Cuenta del piloto de Copiloto Digital'
$env:COPILOTO_API_URL = 'http://127.0.0.1:3001'
$env:COPILOTO_USERNAME = $pilotCredential.UserName
try {
    $env:COPILOTO_PASSWORD = $pilotCredential.GetNetworkCredential().Password
    pnpm.cmd pilot:report record --file tmp/pilot/observacion-local.json
    pnpm.cmd pilot:report list
    $pilotId = Read-Host 'UUID de la muestra registrada que se exportará'
    pnpm.cmd pilot:report export --id $pilotId --format json --output tmp/pilot/informe-local.json
    pnpm.cmd pilot:report export --id $pilotId --format csv --output tmp/pilot/informe-local.csv
} finally {
    Remove-Item Env:COPILOTO_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:COPILOTO_USERNAME -ErrorAction SilentlyContinue
    Remove-Item Env:COPILOTO_API_URL -ErrorAction SilentlyContinue
    $pilotCredential = $null
}
```

El script autentica contra el origen indicado y cierra su sesión al terminar cada operación. Las salidas se crean dentro del proyecto, rechazan enlaces en la ruta y **no sobrescriben archivos existentes**; elegir otro nombre para una nueva exportación. `tmp/pilot/` es almacenamiento local: conservar el original y el informe revisado según el procedimiento privado del proyecto, sin subir datos sensibles al repositorio.

Repetir `record` con el mismo UUID y contenido recupera la misma muestra; cambiar su contenido con el mismo UUID provoca conflicto. No existe edición de muestras en esta herramienta. Ante una corrección posterior, conservar el registro original y crear una nueva observación con UUID nuevo, indicando en notas qué muestra sustituye; no sumarlas como muestras independientes. `list` muestra hasta 100 registros recientes; la API también permite `limit`/`offset`.

El **JSON es el registro completo**: incluye `observation`, los seis indicadores y `metricsSnapshot` con denominadores, no medidos y alcance. Revisar sus valores `null` antes de interpretar el CSV resumido. El CSV del piloto y el CSV de la pantalla Métricas son exportaciones distintas; conservar ambos con su período y contexto.

API disponible para soporte autenticado: `POST /pilot-runs`, `GET /pilot-runs?limit=100&offset=0`, `GET /pilot-runs/:id` y `GET /metrics?from=ISO&to=ISO&scope=operational|simulated|all`. El selector de alcance envía un único valor; la última forma ilustra las opciones permitidas, no una URL literal para copiar.

## 5. Contingencias del turno

| Incidencia                                            | Acción inmediata del operador                                                                                                                                                                                | Recuperación a cargo de Boris y evidencia                                                                                                                                                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sin conexión / API caída**                          | Leer la hora de última actualización; no asumir que lo visible está actualizado ni que una acción se guardó. Registrar temporalmente la atención por el procedimiento manual del local con referencia única. | Restablecer servicios, comprobar `/ready` y actualizar. Conciliar las referencias antes de ingresar la contingencia para evitar duplicados; marcar su origen manual en la bitácora.                                                                 |
| **Hay una operación sin resolver**                    | No crear otro pedido ni borrar el perfil. Conservar usuario y servidor; usar **Reintentar operación** para la misma solicitud al recuperar conexión.                                                         | Revisar el resultado/conflicto. Si exige login, reautenticar con el mismo usuario; el registro de recuperación no se transfiere a otra cuenta o API.                                                                                                |
| **Asistente equivocado, consulta especial o reclamo** | **Tomar conversación**; si afecta a todo el turno, **Pausar asistente**. Atender por el canal autorizado y registrar el caso.                                                                                | Corregir catálogo/reglas/configuración según causa, evaluar la regresión afectada y reactivar sólo tras revisión. No clasificar el caso como resuelto automáticamente.                                                                              |
| **Evento fallido o producto desconocido**             | Abrir conversación/incidencia y conservar el pedido original. **Derivar a revisión** cuando corresponda; no omitir líneas ni confirmar una comanda parcial.                                                  | Resolver mapping/disponibilidad con el snapshot original. Reintentar el evento pertinente después de corregir y verificar que exista un único pedido.                                                                                               |
| **Importe externo diferente del catálogo**            | Revisar líneas y monto original; no sobrescribir el importe cobrado. Confirmar para cocina sólo después de comprobar la discrepancia y su indicación de revisión.                                            | Conciliar con proveedor y registrar causa/decisión. El total local y el snapshot externo se mantienen diferenciados.                                                                                                                                |
| **Envío u operación externa `uncertain` / `sending`** | Detener reenvíos; abrir **Ver operaciones externas** o revisar el estado de salida y comprobar el proveedor.                                                                                                 | Para una operación de marketplace incierta, ingresar como administrador y **Conciliar resultado verificado** con evidencia. Este formulario no concilia mensajes de WhatsApp. No crear una segunda aceptación o respuesta sólo por perder el acuse. |
| **Cancelación externa o interna**                     | Conservar ambos estados y comprobar el proveedor. Una cancelación local no prueba una cancelación comercial; no preparar un pedido cancelado externamente.                                                   | Verificar historial, tombstone y comando correspondiente; registrar el caso y conciliar sin resucitar el pedido.                                                                                                                                    |
| **Credencial vencida / canal sin ingreso**            | Atender en la herramienta oficial del canal y registrar la contingencia sin duplicar pedidos.                                                                                                                | Revisar alerta y acceso privado del backend; renovar/configurar, reiniciar cuando corresponda y repetir la prueba autorizada. No poner secretos en el cliente.                                                                                      |
| **Respaldo fallido o recuperación necesaria**         | Avisar a Boris; conservar evidencia del último respaldo válido.                                                                                                                                              | Verificar copia independiente y huella. Probar restauración en base aislada; seguir [operación](OPERACION_CIERRE.md), sin restaurar sobre la base operativa para un ensayo.                                                                         |

Antes de cada turno comprobar conexión, catálogo/agotados, disponibilidad de canales y antigüedad del respaldo. Al cerrar, revisar incidencias, operaciones inciertas, contingencias por conciliar y respaldo. Mantener API/worker/PostgreSQL activos durante la recepción de pedidos; cerrar el escritorio no garantiza que el backend siga disponible.

## 6. Guion de demo sintética de 6 minutos y 30 segundos

Preparar una base de demostración, catálogo ficticio, cuentas de los tres roles y candidato identificado por SHA. Mantener reglas locales y proveedores reales deshabilitados. Limpiar o redactar la pantalla y el video para que no aparezcan credenciales o datos del local. Preparar al menos una conversación con consulta y salida simulada registrada.

La fixture existente puede procesarse antes de grabar con API local y credenciales privadas de atención/admin:

```powershell
pnpm.cmd simulate:channel tests/channels/whatsapp-message.json --dispatch-simulation
```

El simulador requiere `COPILOTO_API_URL` cuando el origen cambia y `COPILOTO_USERNAME`/`COPILOTO_PASSWORD` en el entorno privado, como en el bloque anterior. El parámetro sólo despacha una salida **simulada**; no habilita WhatsApp real. Repetir la fixture conserva su identidad y no debe crear otra consulta. Usar una base de demo separada; si se necesita un caso nuevo, preparar una copia ficticia con identidad nueva y consistente.

| Tiempo        | Acción en pantalla                                                                                                              | Explicación que debe quedar en el video                                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0:00–0:40** | Mostrar versión/candidato e ingresar como atención; comprobar **Conectado**.                                                    | “Ensayo con datos sintéticos y reglas locales. No acredita habilitación de los proveedores ni resultados de un piloto”.                                                           |
| **0:40–1:35** | Abrir la conversación preparada y mostrar consulta/salida, identificando simulación y registro.                                 | Diferenciar sugerencia copiada, salida simulada y entrega real. Mostrar toma humana sin afirmar que se envió al cliente.                                                          |
| **1:35–2:40** | Crear pedido del mismo canal, seleccionar conversación, guardar, editar cantidad y revisar total; confirmar para cocina.        | Mostrar trazabilidad y confirmación humana. Si se exhibe un marketplace, identificar fixture/sandbox y diferenciar importe original, aceptación comercial y confirmación interna. |
| **2:40–3:40** | Cerrar sesión e ingresar como cocina; pasar confirmado a preparación y listo. Volver como atención y completar entrega interna. | Roles separados e historial. “Listo” y “entregado” internos no son callbacks certificados del proveedor.                                                                          |
| **3:40–4:30** | Seleccionar salida registrada y **Marcar respuesta útil** en la consulta.                                                       | Explicar evaluación humana y tiempo de registro local. Mantener sin medir cualquier consulta sin respuesta evaluable.                                                             |
| **4:30–5:35** | Abrir Métricas con alcance de simulaciones, consultar período y exportar CSV.                                                   | Leer muestras/cobertura y **Sin medir**. Mostrar que preparado, aceptado, entregado y resuelto son medidas diferentes; no anunciar ahorro, costo o ROI inexistentes.              |
| **5:35–6:30** | Mostrar historial, controles de pausa/toma humana y una incidencia preparada; explicar respaldo y siguiente validación real.    | Contingencia sin recrear pedidos y cierre con los pendientes reales de cada canal, instalación externa y piloto.                                                                  |

Si un paso falla, registrar el defecto y corregir/repetir la captura con el mismo candidato; si cambia código o paquete, actualizar SHA/huellas de la demo. El video muestra funcionalidades, no reemplaza las actas de proveedores, la aceptación en PC nuevo ni el piloto del local.

### Grabación automatizada

Como alternativa al guion manual de 6:30, `tests/e2e/demo.mjs` recorre la aplicación real durante aproximadamente **5:50**, con rótulos de demostración sintética y sin audio. Crea una base, usuarios y perfil de Electron propios; desactiva proveedores/LLM remotos y limpia sus servicios/base al terminar. Requiere `TEST_DATABASE_URL` explícita de pruebas con permiso para crear bases temporales, igual que la campaña E2E. No usar una base operativa.

```powershell
# Preparar sólo el codificador de la versión Playwright del repositorio.
pnpm.cmd --filter @copiloto/desktop exec playwright install ffmpeg
pnpm.cmd demo:system
```

Guarda video WebM, capturas y `demo-report.json` en una carpeta propia bajo `tmp/system/`. Revisar `status`, duración entre 5 y 7 minutos, huella y todos los campos de limpieza. `pnpm.cmd demo:system --quick` permite revisar el guion con pausas reducidas; su salida **no acredita** la duración de la demo final.

## 7. Aceptación real en otro PC Windows

La prueba se ejecuta físicamente en un equipo/VM distinto al de desarrollo. Este checklist corresponde a **cliente con backend central preparado**; sólo necesita el instalador y conectividad al servidor. Para desplegar todo en el mismo PC se siguen además las herramientas, PostgreSQL y API del [README](../README.md).

| Control                                                                         | Evidencia que debe conservar Boris                                                                                                                              | Estado inicial                  |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Windows x64 nuevo, usuario estándar, sin Node/pnpm de desarrollo en el cliente. | Versión de Windows, arquitectura, condición inicial y fecha.                                                                                                    | Pendiente de ejecución externa. |
| Instalador y `manifest.json` del mismo candidato.                               | SHA Git, versión, nombre del artefacto, SHA-256 calculado y comparado. Registrar cualquier bloqueo de Windows sin desactivar protecciones.                      | Pendiente.                      |
| Origen API correcto en paquete y backend `/ready` accesible.                    | URL redactada cuando corresponda, resultado de conexión/esquema, fecha y captura. `127.0.0.1` sólo sirve si API está en ese mismo PC.                           | Pendiente.                      |
| Instalación, apertura y acceso con tres roles.                                  | Resultado por rol; cocina sin Atención/Métricas ni confirmación/entrega no autorizada. No distribuir `.env` ni contraseñas de base/proveedor.                   | Pendiente.                      |
| Pedido hasta entrega y trazabilidad.                                            | Borrador ausente en cocina; edición/recalculo; confirmación; preparación/listo; entrega; historial y conversación conservados.                                  | Pendiente.                      |
| Agotado, rechazo y cancelación con motivo.                                      | Bloqueo por disponibilidad y estados/historial correctos. En externos, comprobar por separado el estado comercial.                                              | Pendiente.                      |
| Conversación, evaluación útil y Métricas/CSV.                                   | Muestra de evaluación real/sintética identificada, período/scope aplicados, denominadores/null y descarga legible.                                              | Pendiente.                      |
| Desconexión, cierre con cambios y operación incierta.                           | Avisos visibles; recuperación de la misma solicitud con el mismo usuario/API; un único pedido después del reintento. Ejercitar sin afectar operación comercial. | Pendiente.                      |
| Reinicio de cliente y continuidad del backend.                                  | Login nuevamente requerido, datos persistentes, servicios disponibles y ausencia de duplicados.                                                                 | Pendiente.                      |
| Respaldo y retorno.                                                             | Copia independiente, huella y restauración aislada documentadas por el administrador; no basta con que exista un `.dump`.                                       | Pendiente.                      |
| Canales reales y aprobación de cierre.                                          | Actas separadas por WhatsApp/Uber/PedidosYa y entorno; pendientes/defectos explícitos y aprobación del resultado.                                               | Pendiente.                      |

Registrar en cada fila: aprobado/fallido/bloqueado, responsable, fecha, versión/huella y referencia de evidencia redactada. Las pruebas automatizadas del desarrollador y una instalación en su propio PC no permiten cambiar estas filas a aprobadas. Antes de la entrega final, alinear candidato, instalador, manual, demo y evidencias; promover mediante los controles del repositorio según el plan.
