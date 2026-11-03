# Grabar la demostración sintética

`tests/e2e/demo.mjs` recorre la aplicación real en Electron con PostgreSQL, API y perfil nuevos. Produce un video WebM sin audio, con rótulos visibles que identifican los datos sintéticos y explican cada paso. No contacta WhatsApp, Uber Eats, PedidosYa ni un LLM remoto. La demo no acredita piloto del local, instalación en otro PC o activación de proveedores.

Requisitos: dependencias instaladas, PostgreSQL accesible, `TEST_DATABASE_URL` definida de forma privada con permiso para crear y eliminar **bases nuevas de prueba**, y los binarios compilados. Nunca se usa automáticamente `DATABASE_URL`. El entorno genera su propio nombre de base y sólo elimina esa base al terminar.

Instalar únicamente el codificador de Playwright y compilar desde la raíz:

```powershell
pnpm --filter @copiloto/desktop exec playwright install ffmpeg
pnpm build
```

Este componente de grabación se descarga a la caché local de Playwright; no forma parte del instalador de la aplicación. Si falta, Electron puede iniciar sin completar la carga grabada. Un fallo de arranque no acredita un video generado.

Primero verificar el guion sin las pausas de presentación:

```powershell
node tests/e2e/demo.mjs --quick
```

El modo corto declara `mode: quick-script-check` y `durationWithinFiveToSevenMinutes: false`; sirve para comprobar selectores, grabación y limpieza. Después de congelar el código en un commit y verificar un árbol limpio, ejecutar la grabación de aproximadamente **5 minutos y 50 segundos**:

```powershell
node tests/e2e/demo.mjs
```

El flujo muestra atención, borrador, agotado, confirmación, cocina, entrega e historial; WhatsApp simulado con evaluación útil y toma humana; un fixture de marketplace con discrepancia de importes y revisión explícita; métricas, datos sin medir y exportación CSV. Los últimos rótulos mantienen pendientes las validaciones externas.

El video, las capturas, el CSV y `demo-report.json` se conservan en una carpeta nueva `tmp/system/<identificador>/`, ignorada por Git. El reporte registra SHA, indicador de cambios sin commit, huella del renderer, capítulos, duración de presentación, huella/tamaño del video y resultado de limpieza. No contiene contraseñas, sesiones ni conexiones PostgreSQL. Confirmar que los diez capítulos estén aprobados, el archivo exista y sea reproducible y `cleanup` informe base eliminada, Electron/API/conexiones cerrados y ninguna incidencia.

La ventana se oculta después de conectar Playwright y la grabación usa la superficie del renderer. El rótulo es una superposición explicativa; los controles, datos y acciones proceden de la aplicación real. Al finalizar, el entorno de pruebas destruye sus propias ventanas para evitar que un formulario incompleto impida la limpieza; el cierre productivo conserva su protección normal.

Si falla un paso, conservar el reporte como fallido y corregir/repetir la grabación con el candidato correspondiente. No usar el modo corto ni un video parcial como evidencia de los cinco a siete minutos. No promover un candidato con `sourceHadUncommittedChanges: true` como si la demo acreditara un commit limpio.
