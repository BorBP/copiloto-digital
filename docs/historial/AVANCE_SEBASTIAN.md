# Avance de Sebastián: canales y asistente

Actualizado el **30 de octubre de 2026**, America/Santiago, según `feature/channels-llm`. El módulo funciona con simuladores y reglas locales. Las pruebas no utilizaron proveedores reales; PR, revisión cruzada y CI del commit final siguen pendientes de comprobar.

## Estado según el plan

| Tarea | Avance comprobado | Pendiente |
|---|---|---|
| C01 — accesos y ejemplos | Modos y ejemplos ficticios de los tres canales documentados. | Credenciales, permisos y recepción/envío reales no acreditados. |
| C02 — normalizador y simulador | Implementado y probado: contrato estricto, inbox persistente, deduplicación y conflictos. Migración `004` aplicada en pruebas. | La CLI tiene sintaxis verificada y sus rutas están cubiertas por integración; falta ejecutarla como recorrido completo. |
| C03 — catálogo y salida LLM | Reglas offline y conector OpenAI implementados; esquema, productos, precios del servidor y borradores sin confirmación automática probados. | Evaluar un modelo remoto con configuración y presupuesto efectivos. |
| C04 — derivación, pausa, timeout y salida | Derivación, generaciones, pausa/toma humana, timeout, presupuesto y reintentos probados con PostgreSQL y proveedores controlados. | Validación de efectos externos reales. |
| C05 — adaptadores y evaluación | Simulaciones multicanal, HMAC y transporte con respuestas controladas; corpus offline **30/30**. | Accesos oficiales y pruebas de proveedor. |
| C06 — diez pedidos y métricas | **10/10** hasta entregado: 4 WhatsApp, 3 PedidosYa y 3 Uber Eats; 40 transiciones humanas, precios e idempotencia verificados. Consulta de uso disponible. | Latencia/costo del LLM real, piloto de negocio y línea base. |
| C07 — evidencia y demostración | Guías, evaluación y recuperación preparadas. | PR, revisión, CI final y demostración del conjunto del equipo. |

Las tareas corresponden al [plan de trabajo](PLAN_TRABAJO_COPILOTO_DIGITAL.md); las estimaciones no son horas registradas. Las pruebas por API no equivalen a una sesión completa mediante botones ni a instalación limpia de Windows.

## Matriz de accesos

| Fuente | Verificado localmente | Estado real |
|---|---|---|
| WhatsApp | Simulador, callback firmado, validación de teléfono y transporte HTTP controlado. | Cuenta, endpoint público, credenciales y entrega pendientes. |
| PedidosYa | Entrada manual/simulada estructurada e identificación externa. | Acceso oficial del local y pruebas pendientes. |
| Uber Eats | Entrada manual/simulada estructurada e identificación externa. | Acceso oficial del local y pruebas pendientes. |
| OpenAI | Conector Responses y esquema, errores y límites sin tráfico remoto. | Clave/modelo, presupuesto y evaluación real pendientes. |

## Persistencia y controles

La migración `004_channels_assistant.sql` conserva las anteriores y añade `automation_epoch`, el actor técnico inactivo y cuatro tablas:

- `channel_events`: identidad por canal/modo, mensaje, hash, lease, intentos y resultado.
- `outbound_messages`: sugerencia o envío separado del pedido, clave de operación, generaciones y huella del catálogo.
- `channel_receipts`: callbacks guardados aunque el ID del proveedor aún no esté asociado a una salida.
- `llm_runs`: proveedor/modelo, reserva y consumo informado de tokens, duración y resultado.

Las claves compuestas mantienen canal, conversación y modo compatibles. `copiloto-assistant` está inactivo y no tiene un hash de contraseña utilizable: atribuye borradores, pero no puede autenticarse ni confirmar. Los precios proceden del servidor y la confirmación requiere una sesión humana autorizada.

La entrada se guarda antes de procesarse. El LLM trabaja sin transacción abierta. Al finalizar se revalidan pausa, generaciones, configuración y catálogo; las FAQ se reconstruyen con datos actuales. Una salida pendiente con huella de catálogo obsoleta se cancela antes de enviarse.

El despacho persiste primero `sending` y después serializa comprobación y efecto externo con bloqueos de configuración, conversación y productos, con límite de 10 segundos. Una toma humana puede esperar a que termine un envío ya iniciado antes de confirmar su cambio. No se puede retirar una petición aceptada por el proveedor. Una interrupción o resultado incierto no provoca reenvío automático.

Los recibos se conservan antes de responder al callback, incluso si llegan antes que el comprobante del envío. Sus fechas indican **recepción local del estado**, no fechas externas certificadas de entrega o lectura.

## Escritorio y comandos

La conversación agrega **Respuestas preparadas**: sugerencias para copiar, simulación explícita, errores y estados inciertos. Copiar no envía el mensaje. Ante incertidumbre se indica revisar el proveedor y no se ofrece reintento automático. La [prueba integral posterior](PRUEBA_INTEGRAL.md) aprobó 16 escenarios con Electron real, incluida copia exacta y simulación desde botones. El instalador y el ensayo con personal del local siguen pendientes.

`pnpm simulate:channel` usa credenciales por entorno y un archivo ficticio. La prueba integral ejecutó el CLI de los tres canales y comprobó sus borradores en el escritorio. `pnpm evaluate:assistant` generó el [reporte de 30 mensajes](../evidencias/evaluacion-asistente.json), utilizando exclusivamente reglas offline.

La guía [Canales y LLM](../CANALES_LLM.md) describe configuración, ejemplos y rutas, incluida `GET /channels/usage`. Worker, WhatsApp real y envío externo comienzan desactivados; OpenAI exige clave/modelo y límites diarios explícitos.

## Resultados locales

| Comprobación | Resultado |
|---|---|
| `pnpm check` | Tipos, compilación y **77 pruebas unitarias** aprobados: 19 contratos, 49 API y 9 escritorio. |
| `pnpm test:integration` | **50 casos hoja** aprobados, sin omisiones; el ejecutor reporta 53 incluyendo tres contenedores de subpruebas. |
| Duplicados, permisos, cuenta técnica, pausa y toma humana | Aprobados en PostgreSQL, incluidos resultados del asistente en curso. |
| Timeout, campos inválidos, productos inexistentes/agotados y presupuesto | Entrada conservada y comportamiento seguro probados con proveedores controlados. |
| Catálogo modificado durante generación o antes del envío | FAQ reconstruida con catálogo vigente o salida pendiente cancelada, respectivamente. |
| Recibo anterior al comprobante de envío | Guardado y reconciliado sin perder el estado informado. |
| Corpus offline | **30/30**: 10 FAQ, 8 pedidos claros, 6 ambiguos/especiales, 3 de persona y 3 de inyección. Cero confirmaciones automáticas y precios inventados observados en esa muestra. |
| Diez pedidos por API | **10/10** hasta entregado; 40 transiciones humanas y reintentos sin duplicar pedidos ni salidas simuladas. Sin llamadas de modelo para reinterpretar pedidos estructurados. |
| Reinicio/respaldo/restauración | **15 tablas** iguales, seis controles aprobados y dos bases temporales propias eliminadas sin fallos. Incluye inbox, sugerencia y uso offline persistentes. |
| CLI, UI e instalador | CLI de tres canales y 16 escenarios de Electron aprobados en la [campaña integral](PRUEBA_INTEGRAL.md). Instalador y ensayo con personal real pendientes. |
| Proveedores reales, piloto y facturación | Sin medición o entrega real acreditada. |
| PR, revisión y CI | Comprobar el check `quality` del commit final; otro commit no valida esta revisión. |

Reporte local de recuperación: `tmp/recovery/recovery_2026-10-30T20-12-39-460Z_2e5e2b21-f126-4faa-b883-7107d3ec3147.json`, excluido de Git. La evidencia resumida de entrega se identifica en `docs/evidencias/sebastian.json`; el reporte del corpus se versiona por separado. No publicar credenciales, tokens, dumps ni conversaciones reales.

## Límites y dependencias

Simulaciones y respuestas HTTP controladas no certifican conexión con proveedores ni calidad de un LLM remoto. La documentación principal de Meta devolvió HTTP 429; se consultó el SDK oficial archivado como referencia y se debe confirmar documentación vigente antes de activar `live`.

Respuesta útil utiliza registros locales y evaluación humana. Una reserva de tokens no es facturación y consumo ausente no significa costo cero. Ahorro, reducción de errores, facilidad de uso y ROI requieren piloto y comparación válida.

El módulo se revisa con Boris y Fabián antes de integrar. Esta entrega no promueve automáticamente `dev`, `test` ni `main`, ni cierra los pendientes de instalador o accesos externos.
