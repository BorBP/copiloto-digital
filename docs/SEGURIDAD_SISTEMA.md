# Revisión y pruebas de seguridad — cierre del 9 de noviembre de 2026

Responsable: **Boris Baier**. Ensayos de aplicación ejecutados el **3 de noviembre**; cierre, paquete y auditoría de dependencias actualizados el **9 de noviembre de 2026** (America/Santiago). Código probado: **`2929fec5790881bb1a9b142696aaeb117fc12172`**. Base revisada: `3b1b97ab4c8a98ace535b6876d70839e980c0090`. Rama de corrección: `codex/auditoria-seguridad`. Alcance autorizado: código del proyecto, API/PostgreSQL de pruebas y Electron con datos sintéticos. No se ejecutaron ataques contra WhatsApp, Uber Eats, PedidosYa, OpenAI, GitHub ni infraestructura ajena. npm/GitHub se consultaron únicamente para avisos y versiones de dependencias.

## Hallazgos corregidos

Las prioridades siguientes son una evaluación del proyecto, no puntuaciones CVSS ni una certificación de ausencia de vulnerabilidades. Los requisitos previos de cada caso son parte de su impacto.

| ID | Hallazgo y condición de explotación | Corrección y evidencia |
|---|---|---|
| SEC-01 · media | Un login que había leído el hash anterior podía emitir una sesión después de que soporte completara el reset de contraseña. También podía emitirla después de una desactivación, aunque en ese caso la comprobación de cuenta activa impedía usarla. Requiere una autenticación válida iniciada antes del cambio. | La creación de sesión revalida hash/actividad dentro de una transacción coordinada con la CLI de usuarios. El bloqueo se adquiere después de scrypt; conserva el permiso de sólo lectura de `users` del rol runtime. Login y soporte fijan READ COMMITTED explícitamente, incluso si el servidor tiene REPEATABLE READ por defecto. Se prueban ambos órdenes y esa configuración alternativa. |
| SEC-02 · disponibilidad | La limitación por IP no acotaba el número global de trabajos de login: intentos desde distintas IP podían encolar consultas y scrypt. El ensayo controlado dejó entrar doce consultas a la vez. | Máximo de cuatro logins en curso por proceso API; los restantes reciben 429/Retry-After antes de entrar a PostgreSQL. Se conserva el límite de diez intentos/minuto por IP y se comprueba que X-Forwarded-For falsificado no lo eluda. No equivale a protección contra ataques volumétricos de red. |
| SEC-03 · media condicionada | La respuesta del proveedor LLM se leía completa antes de verificar su tamaño. Una respuesta externa excesiva/chunked podía consumir memoria por encima del límite. El endpoint es fijo; no se demostró que un usuario pudiera controlar la respuesta del proveedor real. | Lectura limitada a 1.000.000 bytes durante el stream, buffer de tamaño acotado, cancelación por exceso/error/aborto y UTF-8 estricto. Fixture de 2,4 MB que antes se consumía completo ahora se interrumpe. |
| SEC-04 · media local | El respaldo comprobaba el dump, pero podía copiar un manifest de disco distinto de la evidencia en memoria. Una manipulación local podía introducir bytes ajenos o metadata falsa y permitir retención sobre una copia inválida. | Se comprueban ruta/tipo/tamaño/estructura y coherencia del manifest; se genera una copia canónica y se verifica antes de eliminar pares antiguos. Cuatro regresiones fallaban antes; se conserva un caso de copia válida. |
| SEC-05 · media de configuración | Reutilizar un rol PostgreSQL con concesiones previas podía conservar CREATE, TRUNCATE/TRIGGER y permisos/defaults de secuencias que la política runtime pretendía quitar. Requiere ese estado previo del rol y acceso a su conexión, no un bypass HTTP demostrado. | Se revocan ACL directas y defaults anteriores antes de conceder los mínimos. Las pruebas crean su propia base/rol, introducen concesiones obsoletas y verifican rechazo real con SQLSTATE 42501. El login sigue funcionando sin poder modificar usuarios. |

## Refuerzos y dependencias

- **Destino del token del escritorio:** `Api.request` valida ruta y origen antes de enviar Bearer. Se reprodujo la concatenación anterior contra otro puerto loopback con un token sintético. Los callers actuales no aceptan rutas de usuario y la CSP ya bloqueaba destinos distintos en el renderer: es un refuerzo de biblioteca, no una exfiltración remota confirmada de la interfaz.
- **Clave confundida con modelo:** se rechaza configurar la API key como identificador del modelo, evitando publicarla como metadata de estado/ejecución. Depende de una equivocación administrativa; no es un fallo de autenticación remoto.
- **minimatch:** se actualizaron las dependencias modernas 9/10 del empaquetador a **11.0.4** mediante override limitado. El caso controlado de ocho grupos producía 256 entradas ignorando un límite de 32; la versión corregida respeta el límite. El CI comprueba ese comportamiento y la compatibilidad de las ramas antiguas.

El [aviso del mantenedor](https://github.com/isaacs/minimatch/security/advisories/GHSA-g3hv-75wg-m249) identifica la amplificación del optimizador de globparts; el [parche oficial](https://github.com/isaacs/minimatch/commit/77a0f5c4b80bdc641c3c930a1d9edf5ad2db57f8) limita expansión y comparaciones. El [registro de GitHub/npm](https://github.com/advisories/GHSA-g3hv-75wg-m249), actualizado el **4 de noviembre**, acotó el rango a `>=7.0.0 <11.0.1`.

**Resultado actualizado:** el 9 de noviembre, las auditorías **completa y de producción devuelven cero avisos**. El 3 de noviembre la completa todavía reportaba un aviso moderado para `minimatch` **3.1.5 y 5.1.9**, transitivos del empaquetador. El registro corrigió después el rango afectado y ya excluye esas versiones. Se conservan el resultado histórico y las pruebas que confirman que esas ramas no contienen `firstPhasePreProcess` y mantienen la API CommonJS invocable que requieren sus consumidores. No se ignoró ni suprimió ningún aviso. Cero avisos del registro no cubre todo Chromium/Electron, el sistema operativo ni vulnerabilidades desconocidas o publicadas después.

## Controles de ataque comprobados

| Área | Casos ejercitados | Resultado |
|---|---|---|
| SQL y contratos | Metacaracteres SQL en producto/conversación/mensaje/notas; inyección en UUID/filtros/paginación; mass assignment de precio, estado, confirmación y actor. | El texto se conserva como datos; identificadores/campos ajenos se rechazan. No se observó SQLi ni cambio de importe/actor no autorizado. |
| Autenticación | Token falso, cabeceras de rol/identidad, prototype keys, reset/disable concurrentes, intentos distribuidos e IP reenviada falsificada. | Sin bypass en los casos ejercitados; carreras y cola de login corregidas. |
| Roles/IDs | Cocina intenta consultar un borrador conocido, historial, mensajes, métricas y piloto, además de acciones de atención/administración. | 401/403/422 según autenticación/rol/contrato, sin datos privados ni escritura indebida. |
| Webhooks/SSRF | HMAC/JWT alterados, confusión de algoritmo, callbacks privados/ajenos y URL de detalle de Uber controlada en payload. | Firmas y origen/path/redirect bloquean los casos; transporte simulado, sin sondas a redes externas. |
| LLM | Respuesta excesiva, aborto, UTF-8 inválido y salidas/instrucciones que intentan confirmar, cambiar catálogo o saltar revisión humana. | Corte seguro y validación/derivación; sin ejecución de herramientas ni confirmación automática en los casos probados. |
| Electron | XSS almacenado en catálogo/mensajes/notas; script inline/eval desde script normal; Node/sandbox; popup/navegación; storage de credenciales y journal manipulado. | Cinco recorridos de seguridad pasan. No se confirmó XSS/RCE; contraseñas/tokens no se persisten en storage. Las observaciones de cliente de un journal pendiente son datos de negocio y requieren protección del perfil Windows. |
| Repositorio | Escaneo por patrones de claves privadas/OpenAI/AWS y archivos privados `.env` versionados. | Sin candidatos en el árbol analizado. Es un escaneo por patrones, no una garantía sobre todas las formas posibles de secreto ni todo el historial. |

## Repetición y evidencias

Ejecutar desde la raíz, con Node 24 y dependencias del lockfile:

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd check
pnpm.cmd security:dependencies
# TEST_DATABASE_URL debe estar definida privadamente para PostgreSQL de pruebas.
pnpm.cmd test:integration
pnpm.cmd security:desktop
```

Las suites PostgreSQL nunca sustituyen `TEST_DATABASE_URL` por la base operativa. Los casos de permisos necesitan privilegios administrativos únicamente en el clúster de pruebas para crear/eliminar sus propias bases y roles. Una prueba omitida no cuenta como aprobada. Los scripts de soporte siguen usando la cuenta administrativa; no entregar esas credenciales al escritorio.

La evidencia final está en [seguridad-sistema.json](evidencias/seguridad-sistema.json), con el commit del código, resultados, evolución de los avisos y límites. Los logs de reproducción permanecen en `tmp/` y no se publican con tokens o datos personales. Las capturas y la demo del tramo 2 anterior siguen siendo históricas; el nuevo paquete debe identificarse por su propio manifest.


| Validación del código 2929fec | Resultado |
|---|---|
| Tipos y compilación | Aprobados. |
| Unitarias | **152/152**: contratos 25, API 106 y escritorio 21; cero omisiones. |
| PostgreSQL | **106/106** comprobaciones reportadas por Node, incluidos contenedores; cero omisiones. |
| Dependencias | **4/4** controles de amplificación y compatibilidad. Auditorías completa y de producción: cero avisos el 9 de noviembre. |
| Electron funcional | **23/23** recorridos; [reporte](evidencias/seguridad-funcional.json). |
| Electron seguridad | **5/5** recorridos; [reporte](evidencias/seguridad-electron.json). |
| Recuperación | **10 controles y 22 tablas**, sin diferencias de hashes tras restaurar; [reporte](evidencias/seguridad-recuperacion.json). |
| Secretos | Sin candidatos en 185 archivos de texto ni archivos privados de entorno versionados; alcance limitado a los patrones descritos. |
| Windows | Instalador y portable x64 del código probado, con [manifest SHA-256](evidencias/seguridad-windows-manifest.json), árbol limpio, API local y sin firma de editor. |

Las bases y procesos creados por las suites se eliminaron/cerraron correctamente. El paquete sólo distribuye el escritorio: el backend y los scripts requieren su propia actualización. La instalación en otro PC sigue pendiente.

[Candidato Windows corregido en borrador](https://github.com/BorBP/copiloto-digital/releases/tag/untagged-cb18d0cbb5984b42a6e1), visible para cuentas con acceso al repositorio privado. Los candidatos anteriores se conservan como históricos.

El [PR #7](https://github.com/BorBP/copiloto-digital/pull/7) integró las correcciones y evidencias en el candidato del tramo 2. El [PR #6](https://github.com/BorBP/copiloto-digital/pull/6) conserva el historial de esa entrega. Por la [consolidación posterior autorizada](CONSOLIDACION_MAIN.md), la rama vigente es `main`; se retiran `dev` y `test` y se conserva la protección original de `main`. Las pruebas y las evidencias anteriores describen el estado previo a esa reorganización.

## Aplicación y límites

No se agregan ni cambian migraciones. Para que el servidor use los fixes hay que actualizar/recompilar/reiniciar API y escritorio; volver a ejecutar `db:runtime-role` con la cuenta de operaciones para retirar concesiones antiguas del servidor real. El script de respaldo actualizado se usa en la tarea programada correspondiente. No se cambiaron contraseñas, permisos ni respaldos operativos del usuario durante las pruebas.

Queda fuera de esta ejecución: infraestructura HTTPS todavía no provisionada, proveedor/cuenta real, pruebas de red volumétricas, pentest de un host público, acceso físico/malware en Windows y piloto del restaurante. Deben verificarse cuando exista ese entorno. Los resultados describen los casos ensayados; no certifican que el sistema sea invulnerable.
