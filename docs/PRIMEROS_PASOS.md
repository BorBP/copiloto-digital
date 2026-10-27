# Preparación del entorno

Ejecutar los comandos desde la raíz del clon del Copiloto Digital. Cada integrante necesita su propia carpeta de trabajo y una base de datos de desarrollo; consultar [el flujo de GitHub](EQUIPO_GITHUB.md).

## Herramientas

- Git.
- Node.js y pnpm compatibles con `package.json`. El campo `packageManager` indica la versión de pnpm utilizada por el proyecto.
- Docker Desktop con Docker Compose para PostgreSQL, o una instancia PostgreSQL local equivalente.
- Windows para ejecutar y verificar la aplicación de escritorio prevista para la entrega.

Comprobar las herramientas:

```powershell
git --version
node --version
pnpm --version
docker compose version
```

Docker Desktop debe estar iniciado para levantar la base de datos. El escritorio necesita una sesión gráfica. Los comandos de compilación y pruebas no sustituyen la comprobación manual de la ventana.

## Instalar y configurar

```powershell
pnpm install
Copy-Item .env.example .env
```

Copiar `.env.example` solo en la primera preparación; si ya existe `.env`, conservar la configuración y agregar las variables faltantes. El archivo de ejemplo contiene los nombres y valores de desarrollo; los accesos reales se mantienen únicamente en `.env` y en los mecanismos seguros del entorno correspondiente.

Revisar que `DATABASE_URL` coincida con el usuario, contraseña, puerto y base configurados para PostgreSQL. No añadir credenciales de terceros al frontend. No se requieren tokens reales de WhatsApp, PedidosYa, Uber Eats ni un proveedor LLM para revisar el esqueleto del proyecto.

## Iniciar PostgreSQL

```powershell
docker compose up -d postgres
docker compose ps
```

Esperar a que PostgreSQL figure disponible antes de ejecutar:

```powershell
pnpm db:migrate
# En .env, activar ALLOW_DEMO_SEED=true solo para cargar datos ficticios.
pnpm db:seed
```

Las migraciones crean el esquema versionado. La semilla carga datos ficticios para desarrollo. Revisar siempre que `DATABASE_URL` señale a una base de desarrollo antes de ejecutar estos comandos. Si se usa PostgreSQL instalado directamente, omitir Docker y configurar la conexión local equivalente.

## Abrir backend y escritorio

Usar dos terminales en la misma raíz del proyecto:

```powershell
# Terminal 1
pnpm dev:api
```

```powershell
# Terminal 2
pnpm dev:desktop
```

El backend expone `/health` para comprobar que el proceso responde y `/ready` para comprobar su conexión con PostgreSQL. Consultar en la salida del arranque el puerto y dirección efectiva. Un `/health` correcto por sí solo no acredita que la base de datos esté disponible.

El escritorio inicial presenta las vistas de Atención, Cocina y Catálogo con ejemplos marcados como demostración. Las conexiones reales de canales y las funciones de negocio se incorporan por tareas y deben verificarse antes de declararlas operativas.

## Verificar cambios

```powershell
pnpm typecheck
pnpm test
pnpm build
```

Para la prueba de integridad real de PostgreSQL, utilizar una base de pruebas y ejecutar las migraciones sobre esa misma conexión:

```powershell
# Sustituir por la conexión de una base dedicada a pruebas.
$env:DATABASE_URL = 'postgresql://USUARIO:CLAVE@127.0.0.1:55432/copiloto_test'
$env:TEST_DATABASE_URL = $env:DATABASE_URL
pnpm db:migrate
pnpm test:integration
Remove-Item Env:DATABASE_URL, Env:TEST_DATABASE_URL
```

La prueba usa una transacción que se revierte. Sin `TEST_DATABASE_URL`, aparece omitida; eso no acredita que se haya validado PostgreSQL. `pnpm build` compila la base y todavía no produce un instalador Windows.

También probar el recorrido afectado por el cambio. Para las tareas de pedidos, comprobar persistencia, confirmación humana, agotados y duplicados a medida que se implementen. Para escritorio, abrir la ventana y revisar navegación y mensajes de error. Guardar el resultado en el PR.

Después de recibir cambios del equipo:

```powershell
pnpm install --frozen-lockfile
pnpm db:migrate
```

Ejecutar migraciones únicamente si la configuración apunta a la base correcta. No modificar migraciones ya compartidas para ajustar el entorno personal: agregar una migración nueva cuando cambie el esquema.

## Detener el entorno

Detener los procesos de desarrollo con `Ctrl+C` en sus terminales. Para detener el servicio de base de datos conservando sus datos:

```powershell
docker compose stop postgres
```

## Problemas frecuentes

| Síntoma | Comprobación |
|---|---|
| No se encuentra `pnpm` | Verificar instalación y versión declarada en `package.json`; volver a abrir la terminal después de configurar el PATH. |
| Docker no conecta | Iniciar Docker Desktop y comprobar `docker compose ps`. |
| PostgreSQL no arranca | Revisar el log con `docker compose logs postgres`, el puerto y las variables locales. |
| API responde pero `/ready` falla | Revisar `DATABASE_URL`, disponibilidad de PostgreSQL y configuración cargada por el backend. |
| Puerto ocupado | Detener la instancia anterior o ajustar el puerto de desarrollo y la configuración del cliente. |
| Cambiar `.env` no tiene efecto | Reiniciar el proceso correspondiente. |
| Aparecen cambios ajenos al cambiar de rama | Confirmar que cada persona utiliza su propio clon y no la misma carpeta sincronizada. |

Los siguientes pasos de implementación están definidos en el [plan de trabajo](../PLAN_TRABAJO_COPILOTO_DIGITAL.md).
