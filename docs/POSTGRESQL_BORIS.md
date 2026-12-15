# PostgreSQL: operación del módulo de Boris

La migración `001_initial.sql` sigue intacta. `002_business.sql` agrega usuarios, sesiones, autoría y tiempos de pedidos, historial, registro idempotente de operaciones, conversaciones, mensajes y configuración del asistente. No editar migraciones ya aplicadas: crear una nueva.

La ampliación A05-A06 incorpora `003_traceability.sql`, aplicada en desarrollo y pruebas, para relacionar opcionalmente pedidos y conversaciones del mismo canal y auditar evaluaciones de respuesta útil. El detalle funcional y sus evidencias están en [Avance de Boris](historial/AVANCE_BORIS.md).

## Desarrollo y pruebas

La instancia Compose se publica en `127.0.0.1:55432`. El desarrollo utiliza `copiloto_dev`. La prueba usa exclusivamente la URL explícita `TEST_DATABASE_URL`; sus usuarios, productos, pedidos y mensajes ficticios se eliminan por identificadores propios. No trunca tablas.

```powershell
docker compose up -d --wait postgres
pnpm db:migrate
# Activar ALLOW_DEMO_SEED=true en .env solo al cargar datos ficticios.
pnpm db:seed
pnpm typecheck
pnpm test
pnpm build
```

Para una base dedicada a pruebas, establecer `DATABASE_URL` y `TEST_DATABASE_URL` con esa conexión en la sesión, aplicar las migraciones y ejecutar `pnpm test:integration`. No usar la conexión del local en operación. La [guía de instalación](INSTALACION.md) detalla la configuración.

## Integridad y concurrencia

- Precio y nombre histórico por línea; totales calculados en servidor.
- Claves únicas por evento y por pedido externo; reintentos con la misma clave y contenido recuperan el resultado original.
- La actualización de un pedido bloquea su fila; la confirmación bloquea también los productos mientras revisa disponibilidad y precio.
- Las escrituras comprueban `expectedVersion`. Una segunda confirmación con versión obsoleta obtiene conflicto.
- Las mutaciones y el registro idempotente se guardan en una transacción. Los errores no dejan una confirmación o respuesta exitosa parcial.
- La auditoría guarda actor, cambio de estado, fecha y motivo cuando corresponde. El historial es consultable, sin ruta de edición.

La disponibilidad es un indicador declarado por el personal; no representa inventario físico por ingredientes. La estimación de minutos puede retirarse enviando `null`.

## Medición y vínculo con conversaciones

El vínculo opcional `conversationId` permite asociar un pedido con una conversación sin exigirlo para registros manuales. Debe rechazarse una relación entre canales distintos.

La evaluación auditada se registra por medio de `POST /conversations/:id/messages/:messageId/useful-response`, con `responseMessageId` del mensaje saliente. La consulta debe ser entrante, la respuesta igual o posterior y ambas de la misma conversación. Un reintento con la misma respuesta conserva la evaluación; una asociación distinta para una consulta ya evaluada produce conflicto. El resultado conserva el DTO del mensaje con `firstUsefulResponseAt` y `usefulResponse: { messageId, markedBy, markedAt }`.

El instante que cierra la medición corresponde al registro del mensaje saliente (`received_at`), no a la fecha de evaluación. Representa tiempos locales del backend y no entrega efectiva a WhatsApp ni al cliente. La revisión humana del contenido es necesaria para distinguir una respuesta útil de un saludo.

Los filtros opcionales `from`/`to` de `/metrics` utilizan ISO con zona explícita (`Z` o desplazamiento) y ventana `[from,to)`. Seleccionan pedidos por creación y mensajes por recepción local; sin filtros se conserva el histórico completo. Se preservan los campos anteriores y se agrega el origen `timingSource: "local_message_receipt"`, con `inboundQueries`, `unmeasuredQueries` y `measurementCoveragePercent`. La falta de etiqueta no se interpreta como resolución automática. Estas mediciones no calculan por sí solas costos, ahorro o ROI.

## Respaldo y verificación de restauración

La ampliación A06 incorpora los siguientes comandos reproducibles:

```powershell
pnpm db:backup
pnpm verify:recovery
```

`db:backup` crea un archivo de respaldo y un manifiesto con SHA-256 en `tmp/backups/`. Usa `DATABASE_URL`, cargada desde el entorno o `.env`, para la base fuente; los archivos pueden contener datos y permanecen fuera de Git. La comprobación del hash no sustituye una restauración de prueba.

`verify:recovery` exige `TEST_DATABASE_URL` explícita para conectar al entorno de pruebas con permiso para crear bases. Crea dos bases aisladas para su propia fixture, verifica el proceso API antes y después de reiniciar y produce un respaldo. Comprueba tamaño y SHA-256 del archivo exportado, lo copia de vuelta a otra ruta del contenedor, comprueba ese checksum y restaura esa copia en la segunda base. Compara once tablas, incluido el pedido y su historial, y verifica por HTTP la API restaurada. Genera un reporte en `tmp/recovery/`. Solo limpia las bases creadas por esa ejecución; no se utiliza una base existente como destino de restauración ni se elimina para reutilizar su nombre.

Ambos comandos admiten `RECOVERY_POSTGRES_CONTAINER` para indicar el contenedor donde ejecutar los clientes PostgreSQL. Si se omite, se descubre el servicio PostgreSQL de Docker Compose. En el workflow de CI se utiliza el ID del contenedor del servicio. Debe estar disponible Docker y el usuario debe poder consultar `pg_control_system()`; se comprueba que URL y contenedor identifican el mismo clúster antes de operar. Recuperación requiere además permiso para crear bases. No usar credenciales de una instalación en operación.

Para el estado por tarea y los resultados de esta revisión, consultar [Avance de Boris](historial/AVANCE_BORIS.md). El respaldo exportado y su manifiesto permiten comprobar integridad; el ensayo debe verificar también su restauración y la conservación del flujo de pedidos.

### Procedimiento manual de referencia

Estos comandos usan el usuario y base predeterminados de Compose. Ajustarlos si se cambió la configuración. El archivo contiene datos y debe mantenerse fuera de Git; `tmp/` y `*.dump` están excluidos.

```powershell
New-Item -ItemType Directory -Force tmp/backup | Out-Null
docker compose exec -T postgres pg_dump -U copiloto -d copiloto_dev --format=custom --file=/tmp/copiloto-boris.dump
docker compose cp postgres:/tmp/copiloto-boris.dump tmp/backup/copiloto-boris.dump

# Crear una base nueva y vacía, con un nombre que no exista.
docker compose exec -T postgres createdb -U copiloto copiloto_restore_boris
docker compose exec -T postgres pg_restore -U copiloto -d copiloto_restore_boris --no-owner /tmp/copiloto-boris.dump
docker compose exec -T postgres psql -U copiloto -d copiloto_restore_boris -c 'SELECT name FROM schema_migrations ORDER BY name; SELECT count(*) FROM products;'
```

Restaurar siempre primero sobre una base separada y comprobar migraciones, tablas y registros. Si `createdb` indica que el destino existe, elegir otro nombre; no sustituirlo por un borrado automático. Detenerse si falla la creación del destino. La retención y automatización de respaldos de un piloto requieren acordar frecuencia, almacenamiento y restauración con el local.

## Límites actuales

La API guarda mensajes y controla los estados de pausa/toma humana; el envío real al canal y la cancelación de respuestas automáticas en curso corresponden al adaptador de Sebastián. Los mensajes salientes registrados no prueban entrega al proveedor. Las métricas de ahorro, costo y errores comparativos siguen requiriendo datos del piloto.

## Evidencia previa del 27 de octubre de 2026

Estos resultados corresponden al módulo anterior a la ampliación de medición y al verificador de recuperación. No acreditan los cambios nuevos de A05-A06.

- `pnpm check`: tipos, 30 pruebas unitarias y compilación de API, contratos y escritorio aprobados.
- Integración en `copiloto_test`: 19 casos de PostgreSQL/API aprobados, incluidos reintentos simultáneos, doble confirmación, roles, agotados, cambio de precio, edición del resumen, mensajes y retiro de estimación. El ejecutor cuenta además el contenedor de subpruebas y reporta 20 pruebas.
- `002_business.sql` aplicada en desarrollo y pruebas sin modificar la migración anterior.
- Respaldo de `copiloto_dev` restaurado en `copiloto_restore_boris`: restauración sin errores, dos migraciones y diez productos ficticios comprobados.
- Credenciales locales y respaldo excluidos de Git.

## Verificación de la ampliación A05-A06

Se verificaron migración `003`, tipos y compilación, contratos y API, medición y vínculos de conversación, respaldo con manifiesto y reinicio/restauración de la fixture completa. Los conteos finales y el estado de CI de cada revisión se registran en [Avance de Boris](historial/AVANCE_BORIS.md) y en el PR. Los reportes JSON se conservan localmente en `tmp/recovery/` y, al ejecutarse en CI, como artefactos de esa ejecución. Los dumps no se publican.
