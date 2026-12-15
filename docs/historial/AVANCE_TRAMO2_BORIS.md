# Tramo 2 — preparación de activación, piloto y entrega

**Actualización de seguridad — 9 de noviembre de 2026:** el código candidato pasa a **`2929fec`**, con 152 unitarias, 106 comprobaciones PostgreSQL, 23 E2E funcionales, 5 de seguridad y recuperación 10/22 aprobados. Consultar el [informe vigente](../SEGURIDAD_SISTEMA.md), la [evidencia](../evidencias/seguridad-sistema.json) y el [nuevo paquete Windows](https://github.com/BorBP/copiloto-digital/releases/tag/untagged-cb18d0cbb5984b42a6e1). Los resultados y ejecutables de `a7d14c4` que siguen a continuación se conservan como históricos del tramo 2. La [consolidación posterior](CONSOLIDACION_MAIN.md) sitúa todo el trabajo en `main` y retira las ramas anteriores. Las menciones a promoción hacia `test` que siguen son históricas. El entorno público, los proveedores reales y el nuevo PC siguen pendientes.

Responsable: **Boris Baier**. Fecha local: **2 de noviembre de 2026**, America/Santiago. Rama: `codex/boris-validacion-entrega`, desde `test` (`93e6b3d`), que ya reúne el cierre técnico y la instalación desde cero. Código de aplicación probado: **`a7d14c4284edac608064895b803ee030e1f04cf4`**.

**Estado: candidato técnico verificado y publicado para revisión en el [PR #6 hacia test](https://github.com/BorBP/copiloto-digital/pull/6).** Incluye regresión conjunta, demo grabada e instalador. La fusión conserva una aprobación externa y CI obligatorios; no se modificaron protecciones ni se fusionó este PR. Boris confirma que aún no dispone de backend HTTPS ni accesos de proveedores. La activación externa permanece pendiente y este candidato no constituye una versión estable de producción.

El candidato añade las herramientas para medir y operar el piloto. **La activación real y el piloto del restaurante continúan pendientes**: no hay dominio HTTPS, credenciales de canales, modelo remoto ni resultados del nuevo PC configurados o aportados. Las pruebas sintéticas no sustituyen esos resultados.

## Trabajo incorporado

| Tarea | Resultado en el candidato | Estado de aceptación |
|---|---|---|
| C2.1 · Trazabilidad | Selección de conversación al crear pedido; evaluación de respuesta útil desde mensajes; pantalla Métricas con período, cobertura, nulos, alcance operativo/simulado y exportación CSV. Registro de muestras con seis indicadores, denominadores, línea base, costo y snapshot inmutable. | Implementado y verificado con API, PostgreSQL y Electron. |
| C2.2 · WhatsApp real | Preflight privado sin tráfico por defecto y procedimiento de recepción, respuesta, callback, pausa y recuperación. | Preparado; falta cuenta, HTTPS y ensayo real. |
| C2.3 · Asistente | Evaluador configurable `rules|openai`; consentimiento remoto, modelo explícito, presupuesto conservador persistido antes de cada llamada, timeout y reporte de uso desconocido. Regresión con proveedores ficticios. | Reglas verificadas; campaña remota sin ejecutar y sin costo medido. |
| C2.4 · Marketplaces reales | Acta por canal y entorno para demostrar ingreso sin transcripción, importes, aceptación y estados. | Preparado; faltan accesos oficiales, ensayo y activación del local. |
| C2.5 · Recuperación | Commit antes de perder acuse, reinicio, leases vencidos, cancelación fuera de orden, token vencido/futuro y timeout. Conciliación administrativa desde el escritorio con evidencia y acuse durable por intento; un reintento antiguo no altera un envío posterior ni duplica auditoría. | Regresión local y pérdida de ACK en UI/API verificadas; falta repetir con los proveedores habilitados. |
| C2.6 · Piloto | Protocolo de muestra comparable, seis indicadores y herramienta `pilot:report` para registrar/exportar observaciones. | Preparado; falta personal del restaurante y observaciones reales. |
| C2.7 · Correcciones e historial | Listado de pedidos en lotes: tres consultas de datos por página; prueba con 336 pedidos/1008 líneas, paginación, permisos y DTO. Reintento del piloto devuelve evidencia guardada sin recalcular historial. | Correcciones preventivas comprobadas; reserva abierta a hallazgos del piloto. |
| C2.8 · Entrega | Guías de operación, activación, evaluación y piloto; instalador/portable Windows con manifiesto SHA-256; demo sintética de 5:55 subtitulada y sin audio; imagen Linux del backend construida localmente. | Candidato entregado en borrador; versión estable condicionada a aceptación externa y revisión del PR. |

## Evidencias

La evidencia consolidada está en [tramo2-boris.json](../evidencias/tramo2-boris.json). Los reportes originales registran el código de aplicación `a7d14c4` y limpieza completa de sus bases/procesos propios. Los commits posteriores de documentación/evidencia no modifican ese código ni los archivos del paquete.

| Control | Resultado del candidato |
|---|---|
| Tipos y compilación | Aprobados. |
| Unitarias | **132/132**: contratos 25, API 88 y escritorio 19; cero omisiones. |
| Integración PostgreSQL | **91/91** comprobaciones reportadas por Node, incluidos sus contenedores; cero omisiones. Incluye 336 pedidos/1008 líneas y tres consultas de datos por página. |
| Electron integrado | **23/23** recorridos; [reporte](../evidencias/tramo2-electron.json). |
| Asistente local | **30/30** mensajes sintéticos, sin LLM remoto; [reporte](../evidencias/tramo2-asistente.json). |
| Recuperación | **10 controles y 22 tablas**, con hashes idénticos tras restaurar, replay de conciliación y exportación CLI del piloto; [reporte](../evidencias/tramo2-recovery.json). |
| Demo | Diez capítulos; video **5:55.80**, presentación 350.003 s, sin voz y con rótulos; [reporte](../evidencias/tramo2-demo.json). |
| Windows | Instalador y portable x64, origen `http://127.0.0.1:3001`, árbol limpio y sin firma de editor; [manifiesto](../evidencias/tramo2-windows-manifest.json). |
| Backend | Sintaxis compose validada; imagen local `copiloto-api:tramo2-a7d14c4` construida. No se desplegó un host HTTPS real. |
| CI del código | [Push: calidad y paquete Windows aprobados](https://github.com/BorBP/copiloto-digital/actions/runs/41564270043); [PR: calidad aprobada](https://github.com/BorBP/copiloto-digital/actions/runs/41564605561). Los nuevos commits documentales conservan sus propios checks del PR. |

Descargas: [borrador del candidato Windows y demo](https://github.com/BorBP/copiloto-digital/releases/tag/untagged-66d1a9fc5d5c076a7a95), visible para cuentas con permiso sobre el borrador del repositorio privado. Incluye instalador, portable, manifiesto, video y reporte. El backend/API y PostgreSQL se preparan siguiendo el README; el ejecutable sólo distribuye el escritorio.

| Archivo | SHA-256 |
|---|---|
| `Copiloto-Digital-0.1.0-x64-setup.exe` | `682a3a2b68fa306ff5dd5355776782c01c7ae94b6355dac669e59930fb1eab8b` |
| `Copiloto-Digital-0.1.0-x64-portable.exe` | `03e9d868efa306b24e8700b7f93cc11b001ac9ec037a183be1fc919522d7df4c` |

La base local `copiloto_dev` recibió 006/007 después de crear y verificar un respaldo; no se activaron canales. Esto no configura la base del servidor definitivo. Los resultados del tramo 1 permanecen como históricos en su propio avance. No se utiliza el 80% anterior como porcentaje del nuevo alcance ampliado.

## Configuración pendiente para retomar

| Área | Qué preparar o configurar | Dónde |
|---|---|---|
| Backend público | Servidor que permanezca encendido, dominio/DNS, acceso 80/443, HTTPS y comprobación externa de `/ready`. | `deploy/environment.example` → `.env.deploy`, `compose.deploy.yaml`; guía `OPERACION_CIERRE.md`. |
| PostgreSQL y operación | Credenciales distintas de propietario/ejecución, migraciones hasta 007, administrador y cuentas operativas, catálogo/precios/agotados reales. Programar respaldo y elegir copia independiente. | Configuración privada del backend y CLI operativa. La base local existente no acredita el servidor final. |
| Escritorio | Origen definitivo `VITE_API_URL`, recompilar y generar paquete para ese backend; instalar/probar en el nuevo Windows. | Entorno de compilación del escritorio; no contiene claves de canales. |
| WhatsApp | Cuenta/app y teléfono autorizados, token vigente, secreto de app, token de verificación y versión Graph; registrar webhook HTTPS y callbacks. | `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_GRAPH_VERSION`. |
| Uber Eats | Acceso oficial de restaurante, aplicación y local autorizados, credenciales, entorno y webhook. Vincular SKU/modificadores. | `UBER_EATS_CLIENT_ID`, `UBER_EATS_CLIENT_SECRET`, `UBER_EATS_STORE_ID`, `UBER_EATS_ENVIRONMENT`. |
| PedidosYa | Acceso oficial POS/restaurante, modalidad directa/indirecta, credenciales, secreto webhook, remote ID y origen regional concedido. Vincular catálogo/callbacks. | `PEDIDOSYA_USERNAME`, `PEDIDOSYA_PASSWORD`, `PEDIDOSYA_WEBHOOK_SECRET`, `PEDIDOSYA_REMOTE_ID`, `PEDIDOSYA_API_ORIGIN`; moneda real. |
| LLM opcional | Decidir si mantener reglas o probar OpenAI. Para remoto: clave, modelo explícito y límites positivos de llamadas/tokens; ejecutar evaluación autorizada antes de activarlo. | `LLM_PROVIDER`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `LLM_DAILY_CALL_LIMIT`, `LLM_DAILY_TOKEN_LIMIT`. |
| Activación | Habilitar workers y canales de uno en uno después de configurar el entorno autorizado; reiniciar backend y comprobar casos reales. | `CHANNELS_WORKER_ENABLED`, `WHATSAPP_ENABLED`, `WHATSAPP_SEND_ENABLED`, `MARKETPLACES_WORKER_ENABLED`, `UBER_EATS_ENABLED`, `PEDIDOSYA_ENABLED`. Permanecen desactivados por defecto. |
| Aceptación | Personal del local, período/muestra/línea base, pruebas reales de tres canales, instalación en nuevo PC y revisión del PR. | Actas de `ACTIVACION_CANALES.md` y protocolo `PILOTO_Y_OPERACION.md`. |

Las claves permanecen sólo en archivos/entorno privados del backend, fuera de GitHub y del chat. `.env.example` y `deploy/environment.example` documentan nombres y estructura, sin sustituir los accesos concedidos por cada proveedor.

La migración **006** agrega `pilot_runs` y los índices para clasificar métricas; **007** conserva acuses de conciliación por intento. No se modifican las migraciones ya aplicadas. Al actualizar: respaldo, `pnpm.cmd install --frozen-lockfile`, `pnpm.cmd db:migrate`, actualización de permisos runtime cuando corresponda y `pnpm.cmd build`. API y escritorio deben corresponder al mismo candidato.

## Cómo continuar

1. Revisar [activación por canal](../ACTIVACION_CANALES.md) y ejecutar `pnpm.cmd check:integrations`. Los nombres de variables faltantes son informativos; las claves se configuran en el backend privado.
2. Instalar el candidato en el nuevo Windows y completar la campaña del [README](../../README.md). Conservar commit, hash, equipo y resultados.
3. Habilitar backend HTTPS y ejecutar WhatsApp, Uber Eats y PedidosYa por separado. Comprobar sandbox y producción; nunca activar envíos reales basándose sólo en variables completas.
4. Ejecutar [piloto y operación](../PILOTO_Y_OPERACION.md), registrar observaciones con línea base comparable y exportar JSON/CSV. El costo sin medir continúa `null`; un contador de tokens no acredita facturación.
5. Corregir hallazgos, repetir los controles afectados y generar un nuevo paquete si cambia la aplicación. Obtener revisión del PR antes de promover `test` y sólo publicar la versión estable cuando se cumplan los criterios del plan.

La decisión sobre LLM remoto puede ser conservar reglas locales; en ese caso se declara explícitamente que la calidad, latencia y costo del modelo remoto no fueron medidos. Esto no elimina las pruebas obligatorias de los tres canales.

Referencias: [plan de cierre](PLAN_CIERRE_BORIS_DOS_TRAMOS.md), [API y permisos](../API_BORIS.md), [evaluación del asistente](../EVALUACION_ASISTENTE.md), [operación y respaldo](../OPERACION_CIERRE.md).
