# Guía de instalación y operación en Windows

Esta guía detalla la instalación completa **en un PC Windows nuevo**, con datos ficticios y sin credenciales externas. Para una vista general rápida del proyecto, consulta el [README principal](../README.md).

El instalador de Copiloto distribuye únicamente el escritorio: requiere también la API y PostgreSQL activos (`127.0.0.1` identifica el PC donde corre cada servicio en desarrollo local).

## Demostración conjunta con el simulador

El simulador se publica en [BorBP/simulador-whatsapp-copiloto](https://github.com/BorBP/simulador-whatsapp-copiloto), separado de la base de datos e instalador de Copiloto. Para probar ambas aplicaciones en local, instala primero las herramientas de la sección 1 y clona ambos repositorios como carpetas hermanas:

```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\source" | Out-Null
Set-Location "$env:USERPROFILE\source"
git clone --branch main https://github.com/BorBP/copiloto-digital.git
git clone --branch main https://github.com/BorBP/simulador-whatsapp-copiloto.git
Set-Location .\copiloto-digital
node scripts/prepare-local.mjs
pnpm.cmd install --frozen-lockfile
docker compose up -d --wait postgres
pnpm.cmd build
node scripts/demo-prepare.mjs
Set-Location ..\simulador-whatsapp-copiloto
pnpm.cmd install --frozen-lockfile
pnpm.cmd check
```

> Los scripts del simulador también admiten los nombres de carpeta `Copiloto_digital` / `Simulador_WhatsApp` o la variable `COPILOTO_ROOT`.

```text
source/
  copiloto-digital/
  simulador-whatsapp-copiloto/
```

Desde `simulador-whatsapp-copiloto`, abre **01-Iniciar-API.cmd**, **02-Abrir-Copiloto.cmd** y **03-Abrir-Simulador.cmd** en ese orden. Mantén la terminal de la API abierta. La demostración utiliza la API **3002**, base exclusiva `copiloto_simulador_demo` y el archivo privado `.env.demo` (cuentas `demo_atencion`, `demo_cocina` y `demo_admin` con claves aleatorias). Consultarlas solo localmente; nunca subir ni compartir `.env.demo`.

Prueba recomendada: enviar `2 🌭 y 1 🍟 y 3 🥤 para retiro`, revisar la propuesta y confirmar con `sí, confirmo` (`11.700 CLP` con el catálogo demo). Atención confirma el borrador, Cocina prepara y marca listo, y Atención registra salida y entrega. Consulta la [guía completa de pruebas](TESTEO_SIMULADOR.md).

Para actualizar la demo: cerrar ventanas y API, ejecutar `git pull --ff-only` en ambos repositorios, reinstalar con `--frozen-lockfile`, compilar Copiloto, ejecutar `node scripts/demo-prepare.mjs`, compilar el simulador (`pnpm.cmd check`) y volver a abrir los accesos.

El modo operativo habitual de Copiloto usa el puerto **3001** y se configura con los pasos siguientes.

## 1. Instalar herramientas

Usar Windows de 64 bits (**x64**) con virtualización habilitada y recursos suficientes para Docker.

| Orden | Herramienta      | Instalación                                                                                                                                          |
| ----: | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
|     1 | WSL 2            | Seguir la [guía de Microsoft](https://learn.microsoft.com/windows/wsl/install) (`wsl --install` y reiniciar si lo solicita).                         |
|     2 | Docker Desktop   | Instalar [Docker Desktop para Windows x86_64](https://docs.docker.com/desktop/setup/install/windows-install/) usando WSL 2 y **contenedores Linux**. |
|     3 | Git              | Instalar [Git para Windows x64](https://git-scm.com/install/windows) con Git Credential Manager.                                                     |
|     4 | Node.js **24.x** | Instalar el `.msi` x64 de [Node.js 24](https://nodejs.org/download/release/latest-v24.x/) (`>=24 <25`).                                              |
|     5 | pnpm **11.25.0** | Instalar la versión fijada por el proyecto mediante npm.                                                                                             |

Abrir una **PowerShell nueva** tras instalar y comprobar:

```powershell
npm.cmd install --global pnpm@11.25.0
git --version
node --version
pnpm.cmd --version
docker compose version
docker info --format '{{.OSType}}'
```

Se espera Node `v24.x`, pnpm `11.25.0`, Compose disponible y motor **`linux`**.

## 2. Descargar el sistema desde main

```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\source" | Out-Null
Set-Location "$env:USERPROFILE\source"
git clone --branch main https://github.com/BorBP/copiloto-digital.git
Set-Location .\copiloto-digital
git branch --show-current
git log -1 --oneline
```

Todos los comandos siguientes se ejecutan en la raíz del repositorio (`package.json` y `compose.yaml`).

## 3. Preparar configuración y dependencias

```powershell
node scripts/prepare-local.mjs
pnpm.cmd install --frozen-lockfile
```

`prepare-local.mjs` crea `.env` desde `.env.example` con una contraseña aleatoria de PostgreSQL y `DATABASE_URL` consistente (si `.env` ya existe, lo conserva).

| Componente          | Configuración inicial                                         |
| ------------------- | ------------------------------------------------------------- |
| PostgreSQL          | `127.0.0.1:55432`, base `copiloto_dev`                        |
| API                 | `http://127.0.0.1:3001`                                       |
| Escritorio          | Se conecta a la API local                                     |
| Asistente y canales | Reglas locales; llamadas remotas y envíos reales desactivados |

## 4. Iniciar PostgreSQL y aplicar el esquema

```powershell
docker compose up -d --wait postgres
docker compose ps
pnpm.cmd db:migrate
```

La base debe figurar `healthy`. Las migraciones se aplican en orden (`001_initial.sql` hasta `010_performance_indexes.sql`). El volumen conserva los datos entre reinicios.

## 5. Cargar productos ficticios

```powershell
$env:ALLOW_DEMO_SEED = 'true'
pnpm.cmd db:seed
Remove-Item Env:ALLOW_DEMO_SEED -ErrorAction SilentlyContinue
```

Carga diez productos demo (dos agotados) sin crear usuarios. Para operar con datos reales, configura el catálogo del local por separado.

## 6. Crear usuarios y contraseñas

Ejecutar una vez por usuario (cada comando solicita contraseña oculta de **12–128 caracteres** con mayúscula, minúscula y número):

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\create-local-user.ps1 -Username admin -DisplayName 'Administrador de pruebas' -Role admin
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\create-local-user.ps1 -Username atencion -DisplayName 'Atención de pruebas' -Role atencion
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\create-local-user.ps1 -Username cocina -DisplayName 'Cocina de pruebas' -Role cocina
```

Para soporte de cuentas (reset, desactivación, revocación de sesiones), consulta [Operación](OPERACION_CIERRE.md).

## 7. Compilar e iniciar la API

```powershell
pnpm.cmd build
pnpm.cmd --filter @copiloto/api start
```

Dejar esta terminal abierta. En otra PowerShell, verificar readiness:

```powershell
Invoke-RestMethod 'http://127.0.0.1:3001/ready'
```

Debe responder `status: ready` y `database: connected` (verifica conexión, migraciones/checksums y configuración inicial).

## 8. Abrir el escritorio o generar instalador

**Desde código compilado** (con API y PostgreSQL activos):

```powershell
pnpm.cmd --filter @copiloto/desktop start
```

**Mediante instalador o portable Windows:**

1. Descargar `Copiloto-Digital-0.1.0-x64-setup.exe` y `manifest.json` desde [Releases](https://github.com/BorBP/copiloto-digital/releases) o artefactos `windows-preview-*` en [Actions](https://github.com/BorBP/copiloto-digital/actions), o generar localmente con `pnpm.cmd package:windows`.
2. Verificar en `manifest.json` el `apiOrigin` (`http://127.0.0.1:3001` para uso local) y el hash SHA-256:

```powershell
Get-FileHash "$env:USERPROFILE\Downloads\Copiloto-Digital-0.1.0-x64-setup.exe" -Algorithm SHA256
```

3. Ejecutar el instalador (candidato sin firma de editor; validar origen y hash) e ingresar con las cuentas del paso 6.

## 9. Prueba de aceptación en el PC

| Orden | Usuario        | Acción                                                              | Resultado esperado                                    |
| ----: | -------------- | ------------------------------------------------------------------- | ----------------------------------------------------- |
|     1 | Atención       | Crear pedido de retiro y guardar borrador.                          | Se conserva; todavía no aparece en cocina.            |
|     2 | Atención       | Editar cantidades, revisar importe y confirmar.                     | Total recalculado y pedido confirmado.                |
|     3 | Cocina         | Ingresar como cocina, preparar y marcar listo.                      | Acciones limitadas al rol.                            |
|     4 | Atención       | Ingresar nuevamente y marcar entregado.                             | Estado final e historial conservados.                 |
|     5 | Atención       | Crear otro borrador y rechazarlo con motivo.                        | Rechazado con historial, sin preparación.             |
|     6 | Atención/admin | Agotar un producto e intentar confirmar un borrador que lo incluya. | Confirmación bloqueada hasta resolver disponibilidad. |
|     7 | Atención       | Detener la API con `Ctrl+C` y volver a iniciarla.                   | Desconexión visible; recuperación al volver la API.   |
|     8 | Cualquiera     | Cerrar y reabrir escritorio.                                        | Persisten pedidos en PostgreSQL y exige login nuevo.  |

## 10. Uso diario y actualización

Tras reiniciar Windows:

```powershell
docker compose up -d --wait postgres
pnpm.cmd --filter @copiloto/api start
```

Para actualizar conservando `.env` y el volumen de datos:

```powershell
git fetch origin --prune
git switch main
git pull --ff-only origin main
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:migrate
pnpm.cmd build
```

**No usar `docker compose down -v`** al actualizar: elimina el volumen de datos.

## Resolver problemas frecuentes

| Síntoma                               | Revisión                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------ |
| `node`/`git`/`pnpm.cmd` no reconocido | Abrir terminal nueva tras instalar y revisar `PATH`.                     |
| Error de versión                      | Exige Node **24.x** (`>=24 <25`) y pnpm **11.25.0**.                     |
| Docker no conecta                     | Abrir Docker Desktop; revisar WSL 2, virtualización y motor Linux.       |
| PostgreSQL rechaza contraseña         | Un volumen ya inicializado conserva la clave original de creación.       |
| `/ready` devuelve 503                 | Revisar `docker compose ps`, `pnpm.cmd db:migrate` y versión del código. |
| Login falla                           | Crear usuarios del paso 6 (`db:seed` no crea cuentas).                   |

## Documentación técnica adicional

- [API y permisos](API_BORIS.md)
- [PostgreSQL y recuperación](POSTGRESQL_BORIS.md)
- [Operación, respaldo y despliegue HTTPS](OPERACION_CIERRE.md)
- [Seguridad y controles verificados](SEGURIDAD_SISTEMA.md)
- [Integraciones con marketplaces](INTEGRACIONES_MARKETPLACES.md)
- [Canales y asistente LLM](CANALES_LLM.md)
- [Activación de canales reales](ACTIVACION_CANALES.md)
- [Evaluación del asistente](EVALUACION_ASISTENTE.md)
- [Piloto y métricas](PILOTO_Y_OPERACION.md)
- [Prueba conjunta con el simulador](TESTEO_SIMULADOR.md)
- [Escritorio y configuración de API remota](../apps/desktop/README.md)
- [Flujo de trabajo en GitHub](EQUIPO_GITHUB.md)
- [Evidencia local de helpers](evidencias/instalacion-local-helpers.json)
