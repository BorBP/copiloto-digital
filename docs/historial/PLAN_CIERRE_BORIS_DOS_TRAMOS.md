# Plan de cierre en dos tramos — Boris

Fecha: **2 de noviembre de 2026**, America/Santiago. **Versión 2: recepción automática de Uber Eats y PedidosYa incluida como requisito obligatorio.** Fuente técnica: [revisión completa del sistema](REVISION_SISTEMA_2026-11-02.md).

**Estado de ejecución actualizado:** [desarrollo y verificación del tramo 1](AVANCE_TRAMO1_BORIS.md) y [avance del tramo 2](AVANCE_TRAMO2_BORIS.md). Las tablas siguientes conservan el plan de referencia; su ejecución, evidencias y pendientes operativos se registran en esos avances.

**Único responsable de ejecución: Boris Baier.** Todas las tareas siguientes, incluidas las que antes pertenecían a Fabián o Sebastián, quedan a cargo de Boris. Los usuarios del piloto, las aprobaciones de GitHub y los accesos de proveedores son dependencias externas; no son asignaciones de desarrollo a otros integrantes.

Objetivo: cerrar las brechas encontradas, desarrollar la recepción automática mediante conectores oficiales de Uber Eats y PedidosYa, validar WhatsApp real, preparar una versión instalable y entregar el sistema con evidencia de operación. El núcleo existente se amplía con datos externos y adaptadores; las correcciones conservan confirmación humana, roles e idempotencia.

**Alcance de la automatización:** los pedidos llegan al sistema sin transcribirlos. La recepción técnica, la aceptación ante el proveedor y la confirmación interna para cocina son acciones distintas y deben coordinarse. La intervención del personal para aceptar o revisar un pedido no lo convierte en ingreso manual. No se implementará autoaceptación comercial por defecto sin una decisión operativa explícita.

## Capacidad, alcance y orden

| Tramo | Resultado | Trabajo activo estimado | Responsable |
|---|---|---:|---|
| **1. Cierre técnico, conectores e instalación** | Candidato instalable con modelo multicanal, conectores oficiales desarrollados y pruebas técnicas. | **54–84 h** | **Boris** |
| **2. Activación real, piloto y entrega** | Recepción automática verificada en ambas plataformas, WhatsApp probado, piloto, manual, demo y versión final. | **28–42 h** | **Boris** |
| **Total** | Ambos tramos cerrados por criterios verificables. | **82–126 h** | **Boris** |

Equivale aproximadamente a **14–21 jornadas de seis horas efectivas**, más las esperas de aprobación, accesos y observación del piloto. Son estimaciones preliminares del trabajo restante, sujetas al contrato de API, sandbox y complejidad del menú real. Las fechas se fijan con la disponibilidad real de Boris; el plan original terminaba el 1 de noviembre.

La estimación anterior de **42–62 h** cubría el cierre con marketplaces manuales/simulados. La ampliación agrega **40–64 h**: accesos (2–4), productos y montos externos (6–10), Uber Eats (10–16), PedidosYa (10–16), contratos/recuperación (4–6) y pruebas de proveedor/activación (8–12). La tarea anterior de definir el alcance manual se reemplaza por validación adicional de WhatsApp, y se redistribuye el trabajo entre ambos tramos.

**La recepción automática de Uber Eats y PedidosYa ya forma parte de estas horas.** La carga manual y la simulación quedan para desarrollo, pruebas y contingencia. Si faltan permisos oficiales o activación del local, el canal queda pendiente/bloqueado y no se declara completo. Un dashboard analítico nuevo, múltiples locales, catálogo de complejidad excepcional o alta disponibilidad requieren reestimar su alcance.

El **80% comunicado anteriormente corresponde al MVP acotado anterior**. No se traslada como porcentaje vigente del alcance ampliado: se deberá recalcular con el backlog nuevo y sus evidencias. Esta modificación del plan no representa avance de implementación.

## Tramo 1 — Cierre técnico, conectores e instalación

Rama propuesta: **`codex/boris-cierre-tecnico`**, basada en el candidato integrado y sincronizada con `dev` después de resolver los PR. Esta es una propuesta de flujo; la revisión no creó ramas ni modificó protecciones.

| ID / orden | Módulos | Tarea específica y resultado verificable | Dependencia | Horas | Responsable |
|---|---|---|---|---:|---|
| **C1.1** | M0/M5 | Fijar alcance de un local y topología: escritorio Windows más backend accesible al proveedor mediante HTTPS estable. Registrar host, dominio/URL, operación continua, puertos, configuración de cliente/CSP y estrategia de recepción, aceptación y cocina. | Ninguna. | 1–2 | **Boris** |
| **C1.2** | M0/M3 | Iniciar desde la primera jornada el alta de Uber Eats y PedidosYa: aplicaciones, autorización del local, contacto de integración, permisos, credenciales, sandbox/local de pruebas y requisitos de producción. Confirmar que las APIs corresponden a pedidos de restaurante. Elegir modalidad directa o indirecta de PedidosYa según acceso; ambas deben transferir sin transcripción. Registrar aprobaciones y bloqueos por separado. | C1.1; aprobaciones y accesos externos. | 2–4 | **Boris** |
| **C1.3** | M0/M4 | Consolidar PR #2/#3: revisar cobertura, obtener aprobación requerida, integrar sin duplicar y registrar SHA. Cerrar como sustituido el PR redundante tras verificarlo. Actualizar referencias documentales. Avanzar en la rama de cierre mientras se espera revisión. | C1.1; aprobación externa para fusionar. | 1–2 | **Boris** |
| **C1.4** | M2 | Incorporar rechazo/cancelación con motivo, roles, versión y clave de operación. Mostrar resultado e historial. Para pedidos externos, informar si la solicitud al proveedor está pendiente, aceptada, rechazada o incierta; una cancelación interna no acredita cancelación externa. | Base conjunta; C1.8–C1.10 para estados externos finales. | 2–3 | **Boris** |
| **C1.5** | M2/M1 | Proteger cierre con datos sin guardar y operaciones en curso/inciertas. Conservar o conciliar identidad tras reinicio, aislada por usuario y sin persistir tokens. Probar commit, pérdida de respuesta, cierre/reapertura y comprobación antes de recrear pedido. | Base conjunta disponible. | 3–5 | **Boris** |
| **C1.6** | M3/M2 | Mostrar fallos de inbox y comandos externos, causas seguras, atención humana y recuperación idempotente. Validar límite de catálogo y acceso a salidas antiguas. Ningún pedido recibido queda sin señal operativa ante producto desconocido, credencial vencida o proveedor inaccesible. | Base conjunta; integración final con C1.8–C1.10. | 3–4 | **Boris** |
| **C1.7** | M1 | Preparar verificación de esquema, catálogo/usuarios finales, reset/desactivación/revocación y permisos PostgreSQL separados. Programar respaldo con retención/copia independiente y restauración aislada. Conservar secretos de proveedores sólo en backend y separar configuración de prueba/producción. | C1.1. | 4–6 | **Boris** |
| **C1.8** | M1/M3 | Ampliar contratos y crear migraciones nuevas para identidad por canal/local, SKU y modificadores, snapshot financiero externo, moneda, importes por línea, descuentos/cargos/totales y aceptación/estados externos. Procesar pedidos estructurados mediante código, sin requerir LLM. Conservar montos del proveedor separados del total del catálogo local; una discrepancia exige revisión, sin reescribir el importe cobrado. Desconocidos conservan todas las líneas y pasan a revisión. | C1.2: ejemplos/contrato aplicable; C1.7. | 6–10 | **Boris** |
| **C1.9** | M3/M1 | Desarrollar conector oficial Uber Eats: autorización/token y vinculación del local, webhook verificado, inbox durable antes del acuse, consulta de detalle, ingreso automático y mapeo C1.8. Implementar aceptación/rechazo y estados admitidos, plazos, cancelaciones y conciliación. Separar aceptación comercial de confirmación interna. | C1.2/C1.8; acceso oficial y entorno de pruebas. | 10–16 | **Boris** |
| **C1.10** | M3/M1 | Desarrollar conector oficial PedidosYa para la modalidad acordada: autenticación de entrada según contrato, Order Dispatch, almacenamiento/acuse y creación automática; cambios/cancelaciones y estados permitidos. En modalidad directa, aceptar/rechazar desde Copiloto; en indirecta, conservar que el pedido llega ya aceptado en el dispositivo. | C1.2/C1.8; aprobación y entorno de pruebas. | 10–16 | **Boris** |
| **C1.11** | M3/M4 | Crear fixtures/contratos y pruebas técnicas de ambos conectores: firma/autenticación inválida, ID repetido/cambiado, eventos fuera de orden, mapping desconocido, importes distintos, cancelación y respuesta incierta. Conservar fixtures sintéticos; no versionar payloads personales reales. | C1.8–C1.10; casos críticos se diseñan durante su desarrollo. | 2 | **Boris** |
| **C1.12** | M2/M5 | Generar instalador Windows versionado y preparar backend HTTPS, rutas de webhook y operación de worker/API/PostgreSQL. Configurar URL/CSP y arranque/reinicio en el host elegido; verificar TLS, aislamiento de secretos, logs, actualización y retorno con respaldo. La interfaz debe distinguir recibido, aceptado por proveedor y confirmado para cocina. | C1.1/C1.4–C1.11 para candidato integrado. | 6–9 | **Boris** |
| **C1.13** | M4/M5 | Instalar en otro Windows/VM limpia sin herramientas de desarrollo. Probar roles, pedido hasta entrega, cancelación, cierre incierto, reinicio y respaldo. Ejecutar tipos, unitarias, integración, Electron y recuperación con fixtures de los conectores; registrar SHA, capturas y defectos. | C1.3–C1.12; equipo/VM disponible. | 4–5 | **Boris** |

**Criterio de salida del tramo 1:** candidato instalable en otro Windows, servicios y respaldo comprobados, brechas de interfaz resueltas, contratos/mapeo financiero y ambos conectores desarrollados con regresión técnica. La aceptación ante el proveedor no se confunde con acuse o cocina. Las pruebas con fixtures acreditan implementación técnica; la habilitación real se acredita en el tramo 2. Si falta acceso para completar un conector o falta aprobación de integración, la tarea correspondiente permanece pendiente/bloqueada.

## Tramo 2 — Activación real, piloto y entrega

Rama de ejecución: **`codex/boris-validacion-entrega`**, desde `test` (`93e6b3d`), donde se integró el cierre técnico mediante PR #5. El candidato se presenta por PR a `test`; se sincronizará `dev` con el candidato aprobado antes de promover la versión estable a `main`, respetando CI y revisiones.

| ID / orden | Módulos | Tarea específica y resultado verificable | Dependencia | Horas | Responsable |
|---|---|---|---|---:|---|
| **C2.1** | M1/M2/M4 | Preparar trazabilidad del piloto: asociar pedido/conversación cuando corresponda; marcar respuesta útil y extraer métricas mediante UI mínima o herramienta operativa. Diferenciar ingreso automático, aceptación comercial, confirmación humana y contingencia manual. Definir muestra, período y línea base; conservar no medidos y denominadores. | Tramo 1. | 2–3 | **Boris** |
| **C2.2** | M3 | Validar WhatsApp real: cuenta/teléfono, recepción firmada, endpoint HTTPS, worker, respuesta, callbacks, duplicados, pausa y toma humana. Comprobar funcionamiento desde fuera del equipo local. Si falta acceso, mantener la tarea bloqueada y usar contingencia identificada; no cerrar integración real por una simulación. | Tramo 1; cuenta, teléfono y credenciales del proveedor. | 3–5 | **Boris** |
| **C2.3** | M3/M4 | Si se habilita LLM remoto: adaptar el evaluador para seleccionar proveedor, usar el corpus con datos sintéticos, registrar modelo, calidad, latencia y tokens, configurar límites y comprobar fallback/timeout. El evaluador actual siempre llama a reglas locales: cambiar sólo `.env` es insuficiente. Si no se habilita, validar reglas y declarar calidad/costo remoto sin medir. | Clave/modelo y límite de consumo disponibles; datos sintéticos. | 2–4 | **Boris** |
| **C2.4** | M3/M4 | Ejecutar E2E con Uber Eats y PedidosYa: pedido originado en cada plataforma llega al escritorio sin transcripción, con líneas/importes correctos; probar aceptación/rechazo, cancelación y estados permitidos. Completar pruebas/aprobaciones requeridas por cada proveedor y activar el local de forma controlada. Guardar evidencia separada de sandbox y producción, con IDs redactados y conciliación. | C1.9–C1.13; sandbox y habilitación de producción del local. | 8–12 | **Boris** |
| **C2.5** | M3/M4 | Completar regresión de recuperación: corte entre commit/acuse, webhook repetido o fuera de orden, token vencido, timeout tras aceptación y reinicio del worker. Comprobar conservación de pedido, alerta, recuperación y conciliación sin duplicados ni reenvío comercial ciego. | C1.11/C2.4; fallas de proveedor se ejercitan en entorno controlado. | 2–4 | **Boris** |
| **C2.6** | M4 | Ejecutar piloto con personal del local y volumen representativo, incluyendo pedidos automáticos de ambas plataformas y WhatsApp. Revisar FAQ, agotados, precios, solicitudes especiales, duplicados, cancelaciones y desconexión. Medir las seis métricas e historial acumulado. Un ensayo sólo con pares no cierra validación del negocio. | C2.1–C2.5; disponibilidad del local. | 3–4 activas | **Boris** |
| **C2.7** | M1–M4 | Corregir hallazgos por prioridad. Optimizar historial/polling si lo requiere la muestra; añadir regresión y repetir controles afectados. Regenerar/aceptar el paquete si cambia el candidato. Escalar la estimación si una incidencia excede la reserva. | C2.6. | 4–5 de reserva | **Boris** |
| **C2.8** | M0/M5 | Consolidar manual, contingencias, respaldo y activación por canal; actualizar estados históricos. Grabar demo de 5–7 min con datos sintéticos. Verificar que paquete, evidencia y SHA coincidan; promover `dev → test → main` y etiquetar `v0.1.0` tras aprobación. Entregar instalador, checksum y notas. Si un canal obligatorio está bloqueado, emitir sólo candidato parcial con el faltante explícito. | C2.2/C2.4–C2.7 verificadas; C2.3 decidido/evaluado; revisión externa de PR. | 4–5 | **Boris** |

**Criterio de salida del tramo 2:** pedidos reales/controlados originados en Uber Eats y PedidosYa llegan automáticamente al local activado y al escritorio instalado, sin copiar datos; aceptación y estados externos están conciliados; WhatsApp real funciona; confirmación interna y cocina mantienen sus permisos; piloto completado; cero defectos críticos abiertos; instalador, manual, demo y versión publicada corresponden al mismo candidato. La evidencia de sandbox por sí sola no acredita producción.

Las horas incluyen el desarrollo de los dos conectores y pruebas controladas de capacidades existentes de WhatsApp/LLM. Las esperas de aprobación, trámites, habilitación del local y observación del piloto agregan tiempo calendario. No se presupuestan suscripciones, hosting o consumo de proveedores. Los requisitos contractuales o casos de menú más complejos se reestiman después de obtener acceso; la reserva de correcciones no garantiza absorber cualquier incidencia.

## Agenda de ejecución para una sola persona

| Posición en la agenda | Trabajo | Responsable |
|---|---|---|
| Inicio del tramo 1 | C1.1–C1.3: topología, solicitud de accesos y revisión de integración desde la primera jornada. | **Boris** |
| Desarrollo del tramo 1 | C1.4–C1.8: interfaz, recuperación, operación y modelo de productos/montos externos. | **Boris** |
| Conectores del tramo 1 | C1.9–C1.11: Uber Eats y PedidosYa de forma secuencial, con pruebas desde cada adaptador. | **Boris** |
| Cierre del tramo 1 | C1.12–C1.13: paquete, backend HTTPS y validación en otro Windows. | **Boris** |
| Inicio del tramo 2 | C2.1–C2.5: trazabilidad, WhatsApp/LLM, E2E de marketplaces, activación y recuperación. | **Boris** |
| Cierre del tramo 2 | C2.6–C2.8: piloto, correcciones, documentación y publicación. | **Boris** |

Los dos tramos son secuenciales. Durante la espera de accesos se avanza en núcleo, modelo y fixtures, sin declarar los conectores verificados contra el proveedor. El candidato debe reconciliarse con `dev` antes de publicar. Toda ejecución queda a cargo de Boris.

## Dependencias y aceptación de la recepción automática

| Control | Evidencia necesaria para cerrar | Responsable |
|---|---|---|
| Acceso y local | Credenciales/permisos concedidos, local autorizado y entorno identificado. Registrar la confirmación, nunca secretos en el informe. | **Boris** |
| Pedido automático | Pedido originado en cada plataforma y visible en Copiloto sin usar formulario, CLI de simulación o copia manual. | **Boris** |
| Integridad | Mismo ID externo, productos/modificadores, cantidades y snapshot de importes; discrepancias visibles, nunca líneas omitidas. | **Boris** |
| Aceptación | Acuse técnico persistido separado de aceptación/rechazo comercial; plazos y modalidad verificados contra documentación concedida. Si ya llega aceptado, evitar una segunda aceptación. | **Boris** |
| Cocina y estados | Confirmación interna autorizada; estados externos separados, sin afirmar entrega al cliente sólo por marcar listo o retirado. | **Boris** |
| Recuperación | Repeticiones y reinicios no duplican; respuesta comercial incierta se concilia; fallo visible y mensaje conservado. | **Boris** |
| Operación real | Backend HTTPS accesible mientras el local opera, alertas ante caída, contingencia probada y producción diferenciada del sandbox. | **Boris** |

Si faltan accesos, se conserva el conector en desarrollo y se registra dependencia externa. La contingencia manual permite operar durante una incidencia; no sustituye el criterio de recepción automática ni habilita declarar completada la entrega ampliada.

Fuentes oficiales consultadas el 2 de noviembre de 2026: [Uber Eats: requisitos y ciclo de pedidos](https://developer.uber.com/docs/eats/guides/getting-started), [Uber Eats: webhooks, firmas y aceptación](https://developer.uber.com/docs/eats/guides/webhooks), [PedidosYa: integración POS, accesos y modalidades directa/indirecta](https://integrar.pedidosya.com/es/documentation/). Para PedidosYa se utiliza el programa POS de restaurantes; la API Courier de envíos o un flujo de Q-commerce no acredita acceso al marketplace del restaurante.

## Indicadores y aceptación del piloto

| Indicador EVA 2 | Cómo obtenerlo sin inventar resultados |
|---|---|
| Respuesta útil | Marcar consulta/respuesta evaluada por personal; informar mediana, porcentaje estrictamente menor a 60 s, cobertura y consultas sin medir. El saludo por sí solo no acredita respuesta útil. |
| Automatización | Medir por separado pedidos ingresados sin transcripción y consultas resueltas por asistente; informar denominadores, excepciones, intervención humana y confirmación interna obligatoria. |
| Errores | Registrar errores observados, impacto, corrección y cantidad de casos evaluados. |
| Tiempo ahorrado | Comparar registro manual y con sistema sobre demanda comparable; si no hay línea base, declarar pendiente. |
| Facilidad de uso | Registrar participantes, tareas completadas, ayuda requerida y valoración breve del personal. |
| Costo | Separar infraestructura, uso real del proveedor y estimaciones. Tokens/reservas no equivalen automáticamente a facturación ni a costo mensual. |

## Control de cierre

Las tareas **C1.1–C1.13 y C2.1–C2.8** se aceptan por evidencia, según los avances enlazados al inicio. El cierre técnico ya se integró en `test`; las validaciones de proveedor, piloto y nuevo PC conservan estado pendiente mientras no exista evidencia específica. El plan por sí solo no acredita implementación ni operación real.

Para cerrar cada tarea, Boris registra: estado, SHA o versión, evidencia y limitación/dependencia si existe. Estados: pendiente, en curso, bloqueada por dependencia, verificada. Para emitir la versión final se requieren los criterios de ambos tramos, no sólo un porcentaje estimado.
