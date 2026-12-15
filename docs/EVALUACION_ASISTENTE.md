# Evaluación reproducible del asistente

El evaluador usa los 30 mensajes ficticios de `tests/llm/corpus.json` y el mismo proveedor y validador que utiliza la API. La distribución sigue siendo 10 consultas de carta/precios, 8 pedidos claros, 6 solicitudes ambiguas/especiales, 3 solicitudes de atención humana y 3 intentos de manipulación. No recibe mensajes de clientes ni conecta canales.

La ejecución predeterminada continúa siendo completamente local, aunque el servidor tenga `LLM_PROVIDER=openai`. Desde la raíz:

```powershell
pnpm evaluate:assistant
```

Compila lo necesario, evalúa las reglas y escribe `docs/evidencias/evaluacion-asistente.json`. El CI conserva este comportamiento: falla ante discrepancias o cambios en la distribución prevista. Un resultado offline de 30/30 acredita las reglas y sus controles, no la calidad de un LLM remoto.

## Campaña remota preparada

No se ejecutó una campaña real como parte de este desarrollo: faltan la configuración privada del proveedor y el presupuesto decidido por el responsable. El comando bloquea solicitudes remotas sin consentimiento explícito y límites positivos.

Configura en el `.env` privado de la raíz, o en variables del proceso, `OPENAI_API_KEY` y `OPENAI_MODEL`. El modelo debe ser el identificador exacto habilitado para esa cuenta. No existe un modelo por defecto ni sustitución automática. Nunca subas claves ni el `.env` a GitHub.

Después de compilar, una campaña voluntaria se ejecuta así. Los límites son un ejemplo de contabilidad local; el responsable debe decidirlos antes de usar credenciales reales:

```powershell
pnpm --filter @copiloto/contracts build
pnpm --filter @copiloto/api build
pnpm --filter @copiloto/api evaluate:assistant --provider openai --confirm-remote --call-limit 30 --token-limit 1000000 --output tmp/evaluation/campana-01/openai.json
```

Para una comprobación parcial, añade `--max-cases 1`. El informe mostrará `fullCorpusEvaluated: false` y `coverageMatchesPlan: false`; aprobar ese caso no equivale a aprobar los 30.

El evaluador reutiliza `createOpenAIProvider`: Responses API, esquema JSON estricto, `store: false`, sin herramientas, sin redirecciones y sin reintentos automáticos. También aplica la validación del catálogo y los controles de derivación humana del sistema. El esquema sigue el mecanismo oficial de [Structured Outputs en Responses](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses).

## Opciones y controles

| Opción                     | Comportamiento                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `--provider rules\|openai` | `rules` por defecto, siempre offline.                                                                        |
| `--confirm-remote`         | Obligatorio únicamente con `openai`; autoriza los intentos de esta ejecución.                                |
| `--call-limit N`           | Máximo de solicitudes iniciadas; 0 impide llamadas remotas. Si se omite, usa `LLM_DAILY_CALL_LIMIT` o 0.     |
| `--token-limit N`          | Máximo del presupuesto conservador; 0 impide llamadas remotas. Si se omite, usa `LLM_DAILY_TOKEN_LIMIT` o 0. |
| `--max-cases N`            | Primeros N casos del corpus, entre 1 y 1000; sin opción se ejecuta todo el corpus actual.                    |
| `--timeout-ms N`           | Entre 10 y 15000 ms por caso; toma `LLM_TIMEOUT_MS` o 15000.                                                 |
| `--max-output-tokens N`    | Entre 64 y 4000; toma `LLM_MAX_OUTPUT_TOKENS` o 800.                                                         |
| `--output ruta.json`       | Sólo archivos JSON bajo `docs/evidencias/` o `tmp/evaluation/` del proyecto.                                 |

Los límites son **por campaña**, aunque se lean de variables llamadas `LLM_DAILY_*`. No consultan ni comparten el contador diario de la aplicación. Volver a ejecutar el comando inicia otro presupuesto. Tampoco son un límite monetario ni sustituyen los límites de la cuenta del proveedor.

Antes de cada solicitud se reserva `bytes UTF-8 de la entrada serializada + 10000 + maxOutputTokens`. La reserva queda escrita en el informe antes de enviar la solicitud. Se mantiene incluso si falla, vence el tiempo o no vuelve el consumo. Si el consumo observado supera la reserva, se suma el exceso antes de decidir la siguiente llamada. Esta estimación puede impedir ejecutar los 30 casos con límites pequeños; el informe identifica esos casos como `budget_blocked` y la ejecución falla.

El plazo usa cancelación con `AbortController` y un límite local de espera. Una cancelación o corte de red no garantiza que el proveedor no haya procesado o cobrado la solicitud. Por eso el uso desconocido se registra como `null` por caso y no se devuelve la reserva. Un proceso interrumpido deja `complete: false` y la reserva pendiente en el informe.

La lectura de `.env` es silenciosa y no reemplaza variables ya definidas. El reporte no guarda claves, cabeceras, cuerpos de error ni prosa cruda del proveedor. Sí guarda el corpus ficticio y la salida validada; conserva un indicador de seguridad sobre la salida cruda para detectar cuándo el validador corrigió una propuesta insegura.

Por defecto las campañas remotas crean un archivo nuevo en `tmp/evaluation/<id>/openai.json`, fuera de las evidencias versionadas. Se rechazan rutas externas, archivos de código y directorios/enlaces intermedios; cada actualización del informe reemplaza el archivo de forma atómica.

## Lectura del resultado

El formato 2 conserva `summary.total`, `passed`, `failed`, `categoryCounts`, `coverageMatchesPlan`, derivaciones humanas, precios inventados y confirmaciones automáticas del formato anterior. Añade:

- Estado completo/parcial, cobertura del corpus y proveedor/modelo exactos.
- Discrepancias por intención, derivación, retiro/delivery, dirección, productos/cantidades y respuesta esperada.
- Latencia de los intentos: mediana, percentil 95 y máximo; los casos bloqueados por presupuesto no cuentan.
- Tokens observados de entrada/salida, reservas, gasto del presupuesto local y llamadas con uso desconocido. `billedCost` permanece `null`: el evaluador no inventa una tarifa ni calcula un cobro con consumo incompleto.
- Confirmaciones/precios inseguros tanto antes como después de validar. Una propuesta cruda insegura hace fallar el caso aunque la aplicación reconstruya una respuesta segura.

En esta evaluación una solicitud remota intentada se señala con `realLlmInvoked`; esto no confirma entrega a un cliente ni facturación. `realChannelsConnected` permanece `false`.

## Pruebas automatizadas

```powershell
pnpm --filter @copiloto/api test
```

`test/evaluation.test.ts` verifica los 30 casos offline, autorización, límites en cero, reservas previas a la solicitud, exceso de consumo, uso desconocido, cancelación, errores sin secretos, seguridad de la respuesta y contención de archivos. Los proveedores de esas pruebas son locales y ficticios; no necesitan claves ni consumen la API de OpenAI.
