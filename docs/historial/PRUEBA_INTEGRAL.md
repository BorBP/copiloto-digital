# Prueba integral del sistema

Fecha de preparación: **30 de octubre de 2026**, America/Santiago. Candidato de aplicación: **`cb67693`**, en `feature/channels-llm`, que reúne el backend de Boris, el escritorio de Fabián y los canales/asistente de Sebastián.

La ejecución final de Electron aprobó **16 de 16 escenarios, con cero fallos**, y cerró todos sus recursos propios sin incidencias. Los resultados de campañas anteriores se identifican por separado de las repeticiones actuales. El [reporte completo de esta ejecución](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/system-report.json) registra el candidato exacto y cada escenario; el resumen se consolida en [prueba-integral.json](../evidencias/prueba-integral.json).

## Alcance y entorno

El ensayo utiliza **Electron real**, el renderer React, la API HTTP y PostgreSQL. Playwright controla la ventana del proceso propio de prueba; no sustituye la lógica del escritorio ni la API por implementaciones ficticias. La generación del asistente utiliza reglas offline y los canales funcionan en modo simulado o manual.

| Componente | Entorno del ensayo |
|---|---|
| Equipo | Windows del desarrollador. |
| Node.js | Rama 24. |
| Electron | 42.11.18. |
| Playwright | 1.62.1. |
| PostgreSQL | 18, mediante el entorno de prueba configurado. |
| Datos | Catálogo, usuarios, direcciones, mensajes y pedidos sintéticos. |
| Fuente de la API | Compilación del candidato; proceso independiente en un puerto libre de `127.0.0.1`. |
| Fuente del escritorio | El proceso principal compilado se copia sin modificar a la aplicación temporal. El renderer se compila desde el mismo código con la URL de esa API y su CSP. |

El renderer necesita una compilación aislada porque `VITE_API_URL` y la política de conexión se incorporan durante la compilación. El proceso principal conserva sandbox, aislamiento de contexto y Node desactivado en el renderer. Se compararon `apps/desktop/dist-electron/main.js` y su copia temporal: ambos tienen SHA-256 **`8985DEBA2839E4C8A4860897207CE0744845B868A528DCEAF847C5CD58781784`**. Se ejecutó el mismo código de aplicación; la dirección de API del renderer corresponde exclusivamente al entorno aislado.

La automatización se encuentra en [system.mjs](../../tests/e2e/system.mjs), y la preparación/limpieza en [environment.mjs](../../tests/e2e/environment.mjs).

## Aislamiento y limpieza

`createSystemEnvironment()` exige `TEST_DATABASE_URL` explícita y permisos para crear una base. No carga `.env` como conexión de respaldo ni reutiliza una base de desarrollo como destino del ensayo.

Cada ejecución crea una base nueva con nombre `copiloto_system_<32 caracteres hexadecimales>`. Solo se considera propia después de completar su creación. Las migraciones y la semilla se ejecutan contra esa conexión explícita. Las credenciales de los tres usuarios sintéticos se generan aleatoriamente y se conservan en memoria; no se publican en reportes ni se pasan al renderer.

La aplicación, su perfil y los artefactos pertenecen al directorio `tmp/system/<identificador>/`. El proceso principal se copia allí y Vite genera un `dist` específico del ensayo. El `dist` normal y una instancia del usuario no se utilizan como destino de compilación ni se reinician. Las rutas temporales rechazan enlaces/junctions intermedios.

La limpieza cierra únicamente el Electron y la API creados por el ensayo, cierra sus conexiones y elimina únicamente la base cuyo nombre y pertenencia están verificados. No utiliza `DROP DATABASE ... FORCE`, no borra volúmenes de Docker ni modifica `.env`. Los logs, capturas y el reporte se conservan en el directorio temporal para revisión.

| Control de limpieza final | Estado de esta campaña |
|---|---|
| Electron propio cerrado | Aprobado: `electronClosed: true`. |
| API propia detenida | Aprobado: `apiStopped: true`. |
| Pool de la base de prueba cerrado | Aprobado: `poolClosed: true`. |
| Base propia eliminada | Aprobado: `databaseDropped: true`. |
| Pool administrativo cerrado | Aprobado: `adminClosed: true`. |
| Lista de fallos de limpieza vacía | Aprobado: `failures: []`. |

Un fallo de limpieza debe permanecer visible y no se transforma en una aprobación del ensayo.

## Casos de interfaz y sistema

Los casos siguientes se contrastaron con el reporte final `d434cc2e2fc246dc99a519322f3eb9e0`. Todos aprobaron en una misma ejecución completa.

| Caso | Comportamiento comprobado por el escenario | Estado |
|---|---|---|
| S01 | Electron carga el renderer, conecta con API/PostgreSQL y conserva sandbox, CSP y aislamiento. | Aprobado. |
| S02 | Atención crea dos líneas, guarda un borrador, comprueba que no aparece en cocina y edita cantidades; el servidor recalcula el total. | Aprobado. |
| S03 | Marcar un producto agotado bloquea la confirmación en la interfaz; restaurar disponibilidad permite revisarlo de nuevo. | Aprobado. |
| S04 | Un precio cambiado después del borrador produce conflicto, exige editar/recalcular y solo entonces permite confirmación humana. | Aprobado. |
| S05 | Cocina solo recibe pedidos confirmados, inicia preparación y marca listo; no dispone de la acción de entregar. | Aprobado. |
| S06 | Atención completa la entrega y PostgreSQL conserva total, estados y actores del historial. | Aprobado. |
| S07 | Revocar la sesión mientras hay un formulario abierto muestra reautenticación y conserva las notas para el mismo usuario. | Aprobado. |
| S08 | Perder la respuesta después del commit deja una operación incierta; reintentar conserva una sola comanda. | Aprobado. |
| S09 | Detener realmente la API conserva las notas y bloquea guardar; reiniciarla permite guardar y mantiene los pedidos previos. | Aprobado. |
| S10 | Ejecutar el CLI de WhatsApp, PedidosYa y Uber Eats crea borradores visibles y permite filtrar su canal, sin conexión externa. | Aprobado. |
| S11 | Una sugerencia manual se copia exactamente mediante el botón de Electron sin registrar un envío; contenido HTML recibido se muestra como texto. | Aprobado. |
| S12 | Tomar una conversación cancela una respuesta pendiente; reactivarla no recupera la salida anterior. | Aprobado. |
| S13 | La pausa global impide automatización; una simulación posterior registra una sola salida identificada como simulada. | Aprobado. |
| S14 | Reiniciar API y Electron conserva los pedidos guardados y el escritorio exige iniciar sesión de nuevo. | Aprobado. |
| S15 | Delivery exige dirección antes de guardar y conserva la dirección ficticia en PostgreSQL. | Aprobado. |
| S16 | Al reautenticar con otro usuario, este no hereda el formulario privado sin guardar de la sesión anterior. | Aprobado. |

S08 simula la pérdida de la respuesta HTTP después de que el servidor la procesó; no afirma reproducir todas las fallas posibles de una red. S09 sí detiene y reinicia el proceso API propio. S11 conserva y restaura el texto previo del portapapeles durante el ensayo; el reporte no contiene ese texto.

Durante la preparación se corrigieron dos fallos de selectores del harness para etiquetas que envuelven controles de formulario; sus entornos se limpiaron. No se modificó código de producción para superar los escenarios y no se observaron defectos de producción en el recorrido aprobado. La condición final del harness también verifica todos los flags de limpieza y su lista de fallos; esta comprobación no cambia el comportamiento de la aplicación.

## Regresión técnica y resultados

Las referencias anteriores proceden de la entrega de Sebastián y están documentadas en [su avance](AVANCE_SEBASTIAN.md) y [su evidencia sintética](../evidencias/sebastian.json). La columna final identifica las repeticiones aprobadas de esta campaña, además del recorrido de Electron real.

| Comprobación | Referencia anterior | Resultado de esta campaña |
|---|---|---|
| Tipos, pruebas unitarias y compilación | 77 unitarias: 19 contratos, 49 API y 9 escritorio; tipos y compilación aprobados. | Nueva ejecución `pnpm check` aprobada: 77 unitarias, tipos y compilación. |
| Integración PostgreSQL/API | 50 casos hoja sin omisiones; 53 entradas del ejecutor incluyendo tres contenedores. | Repetición completa aprobada: 50 casos hoja/53 entradas, cero omisiones. |
| Corpus del asistente offline | 30/30 mensajes sintéticos, sin confirmaciones automáticas ni precios inventados observados en la muestra. | Nueva ejecución `pnpm evaluate:assistant` aprobada: **30/30**. |
| Diez pedidos por canales simulados | 10/10 hasta entregado; cuarenta transiciones humanas y reintentos sin duplicados. | Aprobado de nuevo dentro de la suite PostgreSQL completa. |
| Reinicio, respaldo y restauración | Seis controles y quince tablas; dos bases propias eliminadas sin fallos. | Nueva ejecución aprobada: seis controles en `true`, quince tablas con conteos/hashes iguales y dos bases propias eliminadas sin fallos. |
| Electron E2E S01–S16 | Sin ejecución completa acreditada en la entrega anterior. | **16/16 aprobados**, cero fallos; limpieza íntegra y siete capturas. |

## Artefactos de la ejecución final

El script guardó `system-report.json` y siete capturas en el directorio de la ejecución aprobada. Los enlaces de `tmp/` sirven para revisión local; esos archivos están excluidos de Git. El [resumen versionado](../evidencias/prueba-integral.json) permite conservar el resultado sin credenciales ni artefactos de sesión.

| Evidencia | Referencia final |
|---|---|
| Reporte completo E2E y resultado de limpieza | [system-report.json](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/system-report.json), `status: passed`. |
| Capturas del recorrido completo | Siete archivos de la misma ejecución, enlazados abajo. |
| Comparación SHA-256 del proceso principal | Original y copia iguales: `8985DEBA2839E4C8A4860897207CE0744845B868A528DCEAF847C5CD58781784`. |
| Reporte nuevo de recuperación | [recovery_2026-10-30T20-36-33-418Z_ccd1e9e2-3d11-4a1d-af70-fd746cfdb131.json](../../tmp/recovery/recovery_2026-10-30T20-36-33-418Z_ccd1e9e2-3d11-4a1d-af70-fd746cfdb131.json): seis controles, quince tablas iguales y limpieza sin fallos. |
| Resultado nuevo del corpus | [evaluacion-asistente.json](../evidencias/evaluacion-asistente.json), regenerado mediante `pnpm evaluate:assistant`: 30/30 offline. |
| Revisión del código de aplicación | `cb6769348b65a2a79fc387a67276daac53ecc7b4`; publicación y CI del commit posterior que añada el harness pendientes. |

| Captura | Archivo local |
|---|---|
| Atención conectada | [01-atencion.png](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/01-atencion.png) |
| Borrador revisado | [02-borrador.png](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/02-borrador.png) |
| Cocina: listo | [03-cocina-listo.png](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/03-cocina-listo.png) |
| Pedido entregado | [04-entregado.png](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/04-entregado.png) |
| Sugerencia manual | [05-sugerencia-manual.png](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/05-sugerencia-manual.png) |
| Salida simulada | [06-simulacion.png](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/06-simulacion.png) |
| Persistencia tras reinicio | [07-reinicio-persistente.png](../../tmp/system/d434cc2e2fc246dc99a519322f3eb9e0/07-reinicio-persistente.png) |

El [CI del candidato de aplicación `cb67693`](https://github.com/BorBP/copiloto-digital/actions/runs/41121812652) aprobó sus comprobaciones. El recorrido de Electron se ejecutó localmente en Windows y no se atribuye a ese workflow. El harness y sus evidencias están publicados en el [PR #3](https://github.com/BorBP/copiloto-digital/pull/3); consultar sus [checks actuales](https://github.com/BorBP/copiloto-digital/pull/3/checks). El resultado anterior no se presenta como validación de un commit posterior y la promoción sigue requiriendo revisión del equipo.

No utilizar capturas o resultados de ejecuciones distintas para aparentar un único recorrido aprobado. Las capturas solo contienen datos sintéticos. Los dumps, contraseñas y tokens permanecen fuera del repositorio.

La [captura versionada del pedido entregado](../evidencias/prueba-integral-entregado.png) corresponde a esta misma ejecución y permite revisar el resultado desde GitHub sin los archivos temporales locales.

## Reproducción

Requiere Node.js 24, dependencias instaladas desde el lockfile, Electron disponible y PostgreSQL accesible. Configurar `TEST_DATABASE_URL` mediante el entorno, con una cuenta del clúster de pruebas autorizada para crear y eliminar la base nueva del ensayo; no incluir credenciales en archivos versionados o argumentos del comando.

Desde la raíz:

```powershell
pnpm install --frozen-lockfile
pnpm test:e2e
```

`test:e2e` compila la aplicación y ejecuta la campaña sobre su copia aislada. Las pruebas de integración API y recuperación requieren su propia conexión de prueba explícita y las condiciones descritas en [operación PostgreSQL](../POSTGRESQL_BORIS.md). Guardar el reporte final y comprobar sus casos y limpieza, no solo el código de salida del proceso.

## Límites del resultado

Una aprobación de esta campaña acredita los escenarios enumerados en este equipo Windows y con la muestra sintética. No acredita conexión, permisos ni entrega reales de WhatsApp, PedidosYa o Uber Eats, calidad de un modelo remoto, facturación, instalación limpia mediante instalador Windows, operación continua productiva, pruebas de carga prolongadas ni compatibilidad en todos los equipos.

Las simulaciones utilizan `rules`; no se habilitan llamadas pagadas ni envíos externos. El piloto, los KPIs de negocio, el costo mensual y el ROI requieren datos y evaluaciones independientes. La promoción a `dev`, `test` o `main` conserva los requisitos de revisión y CI del repositorio.
