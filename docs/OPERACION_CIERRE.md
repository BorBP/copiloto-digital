# Operación, usuarios e instalador — tramo 1

Implementación de C1.7/C1.12. La aplicación de escritorio se distribuye separada de un backend central HTTPS. El backend recibe canales, ejecuta workers y persiste en PostgreSQL; debe permanecer disponible durante la operación del local.

## Estado verificable

- `/ready` verifica conexión, conjunto exacto de migraciones y checksums, y la fila inicial de configuración. Una base vacía, migración alterada o versión diferente devuelve 503; no migra ni cambia datos al consultar.
- CLI de soporte implementada: creación, reset de contraseña, desactivación, activación y revocación de sesiones. El reset no reactiva una cuenta deshabilitada; todas las acciones de soporte revocan sesiones anteriores. No se permite habilitar la identidad técnica ni desactivar el último administrador activo.
- Script de rol PostgreSQL de ejecución separado del administrador. API sin privilegios de creación de bases/roles ni modificación de usuarios/migraciones; la cuenta administrativa se usa únicamente en operaciones.
- Respaldo existente ampliado con copia independiente verificada por SHA-256 y retención acotada. La programación se prepara mediante script; no se registra una tarea ni se elige un disco del usuario automáticamente.
- Empaquetado reproducible por comando, con instalador NSIS y portable, manifiesto SHA-256, versión de Electron y URL de API incorporada. La generación de paquete no acredita instalación en otro Windows.

## Backend HTTPS

`Dockerfile.api`, `compose.deploy.yaml` y `deploy/Caddyfile` preparan un entorno separado de desarrollo llamado `copiloto-production`. El volumen de producción no reutiliza el volumen local. El servicio API corre como usuario Node sin privilegios y sólo se publica mediante Caddy; PostgreSQL se publica exclusivamente en loopback para mantenimiento (puerto inicial 55433). El compose local en 55432 sigue independiente.

1. En el servidor, copiar `deploy/environment.example` a `.env.deploy`. Sustituir valores, usar claves aleatorias distintas para propietario y ejecución, y proteger el archivo para el administrador. Las URLs deben representar la misma base; las contraseñas de URL requieren codificación si contienen caracteres reservados.
2. Configurar DNS del dominio al servidor y acceso entrante a 80/443. Caddy gestiona HTTPS cuando el dominio y la conectividad están preparados; no usar certificados inseguros ni desactivar validaciones del cliente.
3. Construir imagen e iniciar únicamente PostgreSQL. Desde la raíz:

```powershell
docker compose --env-file .env.deploy -f compose.deploy.yaml build api
docker compose --env-file .env.deploy -f compose.deploy.yaml up -d --wait postgres
docker compose --env-file .env.deploy -f compose.deploy.yaml run --rm admin apps/api/scripts/database.mjs migrate
docker compose --env-file .env.deploy -f compose.deploy.yaml run --rm admin apps/api/scripts/runtime-role.mjs
```

4. Crear un administrador mediante CLI sin contraseñas en argumentos. Configurar `COPILOTO_USERNAME`, `COPILOTO_DISPLAY_NAME`, `COPILOTO_ROLE` y `COPILOTO_PASSWORD` en el entorno privado de la terminal; `-e NOMBRE` pasa el valor del entorno sin incorporarlo al comando:

```powershell
docker compose --env-file .env.deploy -f compose.deploy.yaml run --rm -e COPILOTO_USERNAME -e COPILOTO_DISPLAY_NAME -e COPILOTO_ROLE -e COPILOTO_PASSWORD admin --import tsx apps/api/scripts/users.ts create
docker compose --env-file .env.deploy -f compose.deploy.yaml up -d --wait api proxy
```

Limpiar las variables de contraseña de la terminal al terminar. Los secretos administrativos sólo están en el servicio de operaciones; no se entrega el archivo `.env.deploy` a los escritorios. No imprimir `docker compose config` sin filtrar: puede resolver contraseñas.

5. Verificar `https://DOMINIO/ready` y login con un escritorio compilado para ese origen. Los conectores/worker permanecen desactivados hasta configurar y validar cada proveedor. El compose pasa expresamente variables de canales a la API; configuración no equivale a autorización ni prueba real.

Se requiere un host con Docker operativo y reinicio del daemon configurado. `restart: unless-stopped` reanuda servicios tras reinicio del daemon; no enciende un equipo apagado ni acredita disponibilidad continua. Caddy se basa en su [configuración oficial de reverse proxy y HTTPS](https://caddyserver.com/docs/quick-starts/reverse-proxy).

## Usuarios y permisos

En un entorno local con una conexión administrativa privada (`ADMIN_DATABASE_URL`, o `DATABASE_URL` si no se especifica), ejecutar:

```powershell
pnpm user:create
pnpm user:manage reset-password
pnpm user:manage disable
pnpm user:manage enable
pnpm user:manage revoke-sessions
```

Siempre se utiliza `COPILOTO_USERNAME`. `reset-password` exige además `COPILOTO_PASSWORD` de 12–128 caracteres. La creación también requiere nombre y rol. No se borran usuarios ni sus historiales. En el servidor se usan los mismos comandos mediante el servicio `admin`, como en el ejemplo de creación.

Para configurar permisos, `pnpm db:runtime-role` requiere `ADMIN_DATABASE_URL`, `COPILOTO_RUNTIME_ROLE` (inicial `copiloto_runtime`) y contraseña aleatoria `COPILOTO_RUNTIME_PASSWORD` de 24–128 caracteres. Rechaza un rol que sea propietario de objetos o miembro de otros roles. Aplicar migraciones con el mismo propietario y volver a ejecutar el script de permisos después de una actualización; la API debe poder consultar `schema_migrations`, pero no modificarla. Respaldos y soporte usan la cuenta administrativa protegida, no la del renderer.

## Respaldo programado y recuperación

Copiar `deploy/backup.environment.example` a `.env.backup` y configurar:

- `BACKUP_DATABASE_URL`: conexión administrativa al PostgreSQL del proyecto que se desea respaldar.
- `BACKUP_POSTGRES_CONTAINER`: contenedor exacto del mismo clúster; el respaldo existente comprueba la identidad antes de operar.
- `BACKUP_COPY_DIRECTORY`: carpeta absoluta existente e independiente del proyecto (por ejemplo un disco de respaldo); nunca su padre, raíz o subcarpeta.
- `BACKUP_RETENTION_DAYS`: de 1 a 365, inicial 14.

```powershell
pnpm db:backup-scheduled
```

El comando crea el respaldo local, copia `.dump` y manifest a `copiloto-managed` en el destino, comprueba nuevamente tamaño/huella y sólo entonces retiene o elimina pares antiguos. Conserva archivos ajenos, incompletos o que no se pueden verificar. La ruta de destino por sí sola no demuestra que el medio sea físicamente independiente; el administrador debe seleccionar almacenamiento apropiado y restringir accesos.

Para Windows, después de comprobar manualmente una copia:

```powershell
powershell -NoProfile -File deploy/register-backup-task.ps1 -DailyAt '03:00'
Start-ScheduledTask -TaskName 'CopilotoDigital-Backup'
Get-ScheduledTaskInfo -TaskName 'CopilotoDigital-Backup'
```

La tarea pertenece al usuario actual, se ejecuta con ventana oculta y requiere sesión iniciada, Node en PATH y Docker accesible. `StartWhenAvailable` recupera una hora omitida cuando sea posible. En un servidor continuo utilizar el planificador del sistema con la misma cuenta y permisos; comprobar periódicamente la última ejecución y antigüedad del respaldo independiente. No se presenta este script como una tarea ya registrada en el equipo del usuario.

El SHA-256 comprueba integridad, no capacidad de restaurar por sí solo. Ejecutar `pnpm verify:recovery` con conexión de prueba explícita y conservar sus checks; para una actualización real, conservar además respaldo y procedimiento de retorno apropiados a sus migraciones. Nunca restaurar sobre datos operativos para comprobar el respaldo.

## Generar Windows

Desde una terminal Windows, definir `VITE_API_URL` con el origen HTTPS del backend final (HTTP sólo se admite para loopback) y ejecutar:

```powershell
pnpm install --frozen-lockfile
pnpm package:windows
```

El empaquetado usa [electron-builder/NSIS](https://www.electron.build/docs/nsis/) fijado en el lockfile y una copia aislada con sólo `dist`, `dist-electron` y metadatos, sin `.env`, dependencias del backend ni fuentes. Conserva `preload.cjs`. Los artefactos se guardan en `release/<versión>-<identificador>/`:

- Instalador `.exe` por usuario, sin exigir elevación.
- Ejecutable portable `.exe`.
- `manifest.json`: versión, Electron, origen de API, SHA del commit, indicador de cambios sin commit, huellas de archivos compilados/artefactos y `signed: false`.

La distribución actual no tiene firma de editor; no debe anunciarse como firmada. La URL de API queda incorporada al renderer/CSP durante compilación: cambiarla requiere regenerar paquete. El instalador no instala automáticamente PostgreSQL ni publica el backend; éstos pertenecen al servidor.

Antes de entregar, instalar en otro Windows con usuario sin Node/pnpm, abrir con tres roles, completar/cancelar pedido, probar desconexión/cierre y reinicio. Registrar SHA del candidato, ruta/huella del instalador y resultado. `cleanMachineInstallationVerified` permanece `false` en el manifiesto hasta acreditar esa prueba independientemente.
