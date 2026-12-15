# Revisión del sistema — 2 de noviembre de 2026

Responsable del cierre: **Boris Baier**. Zona horaria: America/Santiago.

Este informe registra la revisión anterior al desarrollo. Consultar el [avance posterior del tramo 1](AVANCE_TRAMO1_BORIS.md) para los cambios implementados y sus nuevas pruebas; los hallazgos originales se conservan como antecedente.

## Resultado ejecutivo

El núcleo integrado funciona en el entorno de prueba: autenticación, roles, catálogo, disponibilidad, pedidos, confirmación humana, cocina, conversaciones, asistente local y persistencia. La nueva campaña aprobó tipos, compilación, 77 pruebas unitarias, 50 casos de integración PostgreSQL, 16 escenarios de Electron y seis controles de recuperación. No se modificó código de aplicación durante esta revisión.

El sistema todavía requiere trabajo para su entrega: faltan acciones de rechazo/cancelación en escritorio, protección y conciliación ante cierre durante operaciones inciertas, visibilidad de errores de procesamiento, instalador y preparación operativa. Las conexiones reales y los resultados de negocio requieren validación independiente.

El **80% informado anteriormente corresponde al alcance acotado anterior**, ponderado por las 90 horas del plan original. Después de esta revisión, el usuario incorporó como requisito de cierre la recepción automática real de Uber Eats y PedidosYa. Ese porcentaje queda como referencia histórica y no se presenta como avance actual del alcance ampliado. Las nuevas estimaciones se basan en tareas pendientes; no se obtienen restando un porcentaje de las horas originales.

El [plan de cierre, versión 2](PLAN_CIERRE_BORIS_DOS_TRAMOS.md) asigna toda la ejecución pendiente a Boris e incluye ambos conectores oficiales, productos/montos externos y activación real: **54–84 h en el tramo 1 y 28–42 h en el tramo 2; total 82–126 h activas**, más esperas externas. El cronograma original terminaba el 1 de noviembre; corresponde reprogramar el cierre. La ampliación modifica el plan y no representa conectores ya implementados ni pruebas reales ya superadas.

## Alcance y método

Se revisaron el backend Fastify, contratos Zod, cuatro migraciones PostgreSQL, scripts de datos y recuperación, cliente Electron/React, canales, asistente, pruebas, CI, documentación y estado de GitHub. La inspección estática se contrastó con ejecuciones nuevas. No es una auditoría de penetración ni una certificación de producción.

Candidato revisado y ejecutado: **`065e3ff4169a714af9e8c25cf58702f71aaae9f5`**, rama `feature/channels-llm`. Los ensayos utilizaron datos sintéticos, reglas locales, PostgreSQL de prueba y una API/perfil de Electron propios. No se hicieron llamadas a proveedores ni envíos externos. Las pruebas de integración usaron `copiloto_test`; Electron y recuperación crearon y eliminaron sus propias bases temporales.

## Verificación del 2 de noviembre

| Comprobación | Resultado | Evidencia |
|---|---|---|
| Tipos y compilación | Aprobados | `pnpm check`; log local `tmp/revision-2026-11-02-check.log`. |
| Unitarias | **77/77**, cero fallos u omisiones: 19 contratos, 49 API y 9 escritorio | Mismo log. |
| Integración API/PostgreSQL | **50 casos hoja aprobados**; 53 entradas del ejecutor al incluir tres contenedores; cero omisiones | `tmp/revision-2026-11-02-integration.log`. |
| Electron integrado | **16/16**, cero fallos | [Reporte local](../../tmp/system/cbcf27e53a4c4407b8990c0e6e967cb6/system-report.json). |
| Limpieza de Electron | API, ventana y pools propios cerrados; base propia eliminada; cero fallos de limpieza | Mismo reporte. |
| Reinicio, respaldo y restauración | **6/6 controles**, **15 tablas** equivalentes por conteos/huellas; dos bases propias eliminadas sin fallos | [Reporte local](../../tmp/recovery/recovery_2026-11-02T19-33-03-751Z_1850dee2-ae15-4fb0-9efe-8f612c3d57a1.json). |
| Corpus del asistente | Evidencia anterior **30/30**, con reglas locales; no se repitió el evaluador independiente hoy | [Reporte del 30 de octubre](../evidencias/evaluacion-asistente.json). |
| GitHub | `quality` aprobado en el HEAD del PR #3; falta aprobación de revisión | [Checks](https://github.com/BorBP/copiloto-digital/pull/3/checks). |

El resumen portable de esta revisión se conserva en [revision-2026-11-02.json](../evidencias/revision-2026-11-02.json). Los logs y reportes completos de `tmp/` son locales y están excluidos de Git.

Los 16 escenarios cubren pedidos y precios, agotados, permisos, reautenticación, respuesta HTTP perdida y reintento en la misma ventana, caída/reinicio de API, CLI de tres canales, copia de sugerencias, toma humana, pausa global, persistencia tras reinicio y dirección de delivery. No cubren todavía el cierre durante una escritura incierta, instalador, usuarios reales, modelo remoto o proveedores reales.

## Estado por módulo

La tabla conserva los porcentajes del alcance anterior como antecedente. La incorporación obligatoria de automatización en marketplaces exige una nueva línea base antes de informar un porcentaje global vigente.

| Módulo | Estimación histórica | Estado observado | Trabajo pendiente del cierre ampliado |
|---|---:|---|---|
| M0 — Organización y entorno | 95% | Repositorio, contratos, ramas, protecciones y CI preparados. | Resolver PR pendientes y verificar entorno final de instalación. |
| M1 — Backend/PostgreSQL | 100% del alcance técnico implementado | Negocio, roles, transacciones, idempotencia, trazabilidad y recuperación aprobados. | Preparación operativa: configuración, verificación de esquema, cuentas, respaldos y soporte. El porcentaje técnico no significa que el despliegue esté completo. |
| M2 — Escritorio | 90% | Flujos principales aprobados en Electron. | Rechazo/cancelación, cierre seguro, trazabilidad mínima, instalador y ensayo en otro Windows. |
| M3 — Canales/asistente | 75% del alcance anterior | Manual/simulado y reglas locales implementados; conectores opcionales de WhatsApp y OpenAI. | Desarrollar conectores oficiales Uber Eats/PedidosYa y validar recepción automática real; resolver mapeo financiero, errores, cancelaciones y estados; validar WhatsApp real y decidir/evaluar modelo remoto. El código actual de marketplaces sigue manual/simulado. |
| M4 — Integración/evaluación | 85% | Nueva regresión integral aprobada. | Ensayo de volumen, piloto con personal, línea base e indicadores reales. |
| M5 — Entrega | 35% | Guías y evidencias disponibles. | Paquete, instalación limpia, manual consolidado, demo y promoción/versionado final. |

## Hallazgos y prioridades

P1 significa necesario antes de la operación correspondiente; P2 significa soporte, mejora o límite que debe resolverse o declararse para el piloto. Los hallazgos estáticos siguientes no se presentan como incidentes ocurridos en producción.

| ID | Prioridad y tipo | Hallazgo y efecto | Evidencia de código | Tratamiento |
|---|---|---|---|---|
| R01 | P1, brecha funcional | Escritorio confirma y avanza pedidos, pero no expone rechazo/cancelación con motivo. El backend ya admite ambas acciones. | `apps/desktop/src/workspace.tsx:117`, `:127`; `apps/desktop/src/presentation.ts:12`; `apps/api/src/orders.ts:138`. | Acciones autorizadas, motivo obligatorio, historial y regresión. C1.4. |
| R02 | P1, riesgo operativo | Formulario y `WriteQueue` viven en memoria; no hay control de cierre. Cerrar después de un commit con respuesta perdida elimina la clave del reintento. Recrear después con otra clave podría duplicar el pedido. | `apps/desktop/src/api.ts:64`; `apps/desktop/src/workspace.tsx:32`; `apps/desktop/electron/main.ts:9`. | Protección de cierre y mecanismo de conciliación/recuperación sin reenvío automático ni exposición de credenciales. S08 actual sólo acredita reintento en la misma ventana. C1.5. |
| R03 | P1, observabilidad | Un error general deja el evento en `failed`; no deriva por esa ruta a humano ni genera una alerta explícita en escritorio. El worker no selecciona esos fallos para reproceso. El mensaje permanece guardado. | `apps/api/src/channels/service.ts:235`, `:308`; `apps/desktop/src/workspace.tsx:179`. | Aviso visible, causa segura, toma humana y recuperación idempotente explícita. C1.6. |
| R04 | P1, entrega | No existe generador/configuración de instalador; `build` sólo compila. La dirección de API y CSP se incorporan al compilar. El escritorio no levanta API/PostgreSQL. | `apps/desktop/package.json:7`; `apps/desktop/vite.config.ts:6`; `apps/desktop/src/main.tsx:8`; `compose.yaml:1`. | Fijar topología HTTPS, empaquetar y preparar arranque de servicios. C1.1, C1.12–C1.13. |
| R05 | P1 antes del piloto, preparación | `/ready` comprueba `SELECT 1`, sin verificar migraciones. Una base accesible pero incompleta puede informar conexión preparada. Es un límite documentado del endpoint actual. | `apps/api/src/app.ts:75`; `apps/api/src/server.ts:16`. | Verificar esquema/migraciones mediante preflight o readiness ampliada. C1.7. |
| R06 | P1 antes de datos reales, operación | Respaldo funcional pero manual, en `tmp/backups`; no hay programación, retención ni copia independiente. La CLI de usuarios sólo crea; faltan procedimientos de soporte y configuración final. | `apps/api/scripts/backup.mjs:10`; `apps/api/scripts/users.ts:56`; `compose.yaml:5`. | Respaldo programado, restauración, cuentas finales y reset/desactivación/revocación verificables. Separar permisos de API y administración en la instalación final. No se inspeccionaron los privilegios de la cuenta local actual. C1.7. |
| R07 | P2, límites | Asistente rechaza catálogos de más de 100 productos; outbound devuelve sólo las últimas 100 salidas. El escritorio recarga todo el historial de pedidos/conversaciones cada cinco segundos. | `apps/api/src/channels/service.ts:28`, `:98`; `apps/desktop/src/workspace.tsx:43`, `:62`. | Validar tamaño del catálogo y volumen del piloto; paginar/separar historial si lo requiere la muestra. Los límites aceptados deben quedar visibles y documentados. C1.6, C2.6. |
| R08 | P2, trazabilidad/evaluación | El editor manual no vincula conversación; la marcación de respuesta útil y consulta de métricas están por API, sin flujo operativo de escritorio. | `apps/desktop/src/order-editor.tsx:29`; `apps/api/src/routes.ts:147`. | Asociación mínima y herramienta/procedimiento para evaluar y exportar métricas; no se requiere un dashboard nuevo. C2.1. |
| R09 | P1, integración automática obligatoria | WhatsApp/OpenAI no tienen ensayo real acreditado. PedidosYa/Uber Eats no tienen conectores reales. `externalStatus` no se interpreta como modificación/cancelación; contratos y pedidos recalculan a catálogo local sin snapshot financiero externo. El evaluador está fijado a reglas locales. | `apps/api/src/channels/routes.ts:25`; `packages/contracts/src/channels.ts:26`; `apps/api/src/channels/service.ts:161`; `apps/api/src/orders.ts`; `apps/api/scripts/evaluate-assistant.mjs:7`. | Accesos, montos/SKU, conectores, estados y aceptación separados; E2E de plataforma y activación. Cambiar `.env` no valida LLM ni sustituye un conector. C1.2, C1.8–C1.11, C2.2–C2.5. |
| R10 | P2, documentación | Algunas guías aún señalan CLI/UI pendientes, pese a los ensayos aprobados; otras describen 11 tablas frente a las 15 actuales. | `docs/CANALES_LLM.md:56`, `:148`, `:162`; `docs/AVANCE_SEBASTIAN.md:3`, `:10`; `docs/POSTGRESQL_BORIS.md:55`. | Consolidar guía vigente y rotular evidencia histórica. C1.3, C2.8. |

## Situación de GitHub verificada hoy

- [PR #1](https://github.com/BorBP/copiloto-digital/pull/1): integrado en `dev`.
- [PR #2](https://github.com/BorBP/copiloto-digital/pull/2): abierto; backend/escritorio conjunto.
- [PR #3](https://github.com/BorBP/copiloto-digital/pull/3): abierto, técnicamente fusionable, `quality` aprobado; bloqueado por la revisión requerida, sin aprobaciones registradas.
- El HEAD del PR #3 es `065e3ff`; su base `dev` es `30985f7`.
- El commit local de PR #2 es ancestro del candidato integrado. PR #3 ya incorpora esa base conjunta: corresponde elegir una secuencia y cerrar el PR redundante cuando se compruebe su cobertura, sin integrar dos veces el mismo trabajo.
- `dev` exige una aprobación y el check `quality`, también para administradores. Asignar la ejecución a Boris no elimina esa dependencia de revisión. No se cambiaron protecciones ni se fusionaron PR durante esta revisión.

## Condiciones para declarar la entrega

Versión instalable y probada fuera del equipo de desarrollo; flujos normales y de excepción resueltos; respaldo/arranque operables; recepción automática de Uber Eats/PedidosYa desarrollada, validada y activada; WhatsApp real comprobado; cero bloqueos críticos abiertos; piloto documentado; manual, paquete y evidencia asociados al mismo candidato.

La aprobación de ensayos sintéticos no acredita instalación limpia, entrega por proveedores, calidad remota, disponibilidad continua, costos ni retorno económico. Manual/simulación quedan como contingencia y pruebas; no cierran la recepción automática obligatoria. Sin accesos/activación, la integración queda pendiente y la entrega ampliada no se declara completa.
