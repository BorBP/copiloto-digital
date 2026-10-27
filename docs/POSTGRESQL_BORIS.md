# PostgreSQL: operación del módulo de Boris

La migración `001_initial.sql` sigue intacta. `002_business.sql` agrega usuarios, sesiones, autoría y tiempos de pedidos, historial, registro idempotente de operaciones, conversaciones, mensajes y configuración del asistente. No editar migraciones ya aplicadas: crear una nueva.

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

Para una base dedicada a pruebas, establecer `DATABASE_URL` y `TEST_DATABASE_URL` con esa conexión en la sesión, aplicar las migraciones y ejecutar `pnpm test:integration`. No usar la conexión del local en operación. La guía [Primeros pasos](PRIMEROS_PASOS.md) detalla la configuración.

## Integridad y concurrencia

- Precio y nombre histórico por línea; totales calculados en servidor.
- Claves únicas por evento y por pedido externo; reintentos con la misma clave y contenido recuperan el resultado original.
- La actualización de un pedido bloquea su fila; la confirmación bloquea también los productos mientras revisa disponibilidad y precio.
- Las escrituras comprueban `expectedVersion`. Una segunda confirmación con versión obsoleta obtiene conflicto.
- Las mutaciones y el registro idempotente se guardan en una transacción. Los errores no dejan una confirmación o respuesta exitosa parcial.
- La auditoría guarda actor, cambio de estado, fecha y motivo cuando corresponde. El historial es consultable, sin ruta de edición.

La disponibilidad es un indicador declarado por el personal; no representa inventario físico por ingredientes. La estimación de minutos puede retirarse enviando `null`.

## Respaldo y verificación de restauración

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

## Verificación del 27 de octubre de 2026

- `pnpm check`: tipos, 30 pruebas unitarias y compilación de API, contratos y escritorio aprobados.
- Integración en `copiloto_test`: 19 casos de PostgreSQL/API aprobados, incluidos reintentos simultáneos, doble confirmación, roles, agotados, cambio de precio, edición del resumen, mensajes y retiro de estimación. El ejecutor cuenta además el contenedor de subpruebas y reporta 20 pruebas.
- `002_business.sql` aplicada en desarrollo y pruebas sin modificar la migración anterior.
- Respaldo de `copiloto_dev` restaurado en `copiloto_restore_boris`: restauración sin errores, dos migraciones y diez productos ficticios comprobados.
- Credenciales locales y respaldo excluidos de Git.
