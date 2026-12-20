# Copiloto Digital

Aplicación de escritorio Windows para atención, pedidos y cocina, con API y PostgreSQL. El candidato reúne el backend de Boris, el escritorio de Fabián, los canales/asistente de Sebastián y el cierre técnico de Boris.

**Rama para descargar y probar el sistema completo: `main`, única rama permanente.** Repositorio privado: [BorBP/copiloto-digital](https://github.com/BorBP/copiloto-digital). El trabajo de las antiguas ramas `dev`, `test`, `feature/*` y `codex/*` se consolidó en `main`; esas ramas se retiraron. Los cambios futuros usan ramas temporales y PR a `main`, según la [guía del equipo](docs/EQUIPO_GITHUB.md).

`main` contiene el candidato técnico integrado y sus correcciones de seguridad. Su nombre no acredita una entrega productiva: siguen pendientes la instalación en otro PC, el servidor HTTPS, la activación de proveedores y el piloto real.

Esta guía prepara **todo en un mismo PC nuevo**, con datos ficticios y sin credenciales externas. El instalador de Copiloto incluye sólo el escritorio: también necesita API y PostgreSQL activos. `127.0.0.1` identifica el PC donde se ejecuta cada componente.

## Funcionalidades incluidas

- Pedidos por conversación: cantidades, plurales, aclaraciones y contexto por cliente durante 30 minutos. Pregunta por información pendiente antes de crear el borrador.
- Reactivación de chats simulados: recupera una propuesta reciente sin pedido creado, incorpora aclaraciones recibidas durante atención humana y solicita una confirmación nueva. No reprocesa eventos antiguos ni recupera pedidos vencidos o solicitudes que requieren revisión por seguridad.
- Pedidos con emojis: propone los productos de la carta, consulta variantes ambiguas y espera **«sí, confirmo»** del cliente antes de crear el borrador. La confirmación de Atención para cocina sigue siendo independiente.
- [Alergias en pedidos](docs/ALERGIAS_PEDIDOS.md): pregunta antes de crear el borrador, excluye productos que coincidan con la alergia declarada y solicita confirmar el resumen recalculado. Atención revisa ingredientes y contaminación cruzada con cocina; la alerta se conserva en el pedido.
- [Pedidos sin ingredientes](docs/PERSONALIZACION_PEDIDOS.md): responde a «sin tomate», «sin cebolla» o «sin queso crema», conserva las indicaciones por producto y pide confirmar el resumen. No cambia el precio del catálogo y pregunta a qué producto aplicarlas cuando hay ambigüedad.
- Atención confirma el pedido y registra la recepción del dinero con **Pagado** en **Pedidos → Cobro y entrega**. Cocina puede iniciar la preparación después de esa confirmación. Atención registra la salida a reparto y la entrega. En retiros, el pedido pasa de Listo a Entregado.
- Copiloto emite sonidos distintos para un pedido nuevo y una solicitud de atención humana. Cocina recibe el aviso de pedido cuando el pago habilita la preparación. El botón **Sonidos activos** permite silenciar las alertas. Si Windows ofrece una voz local en español, el sonido se acompaña con una frase breve.
- En la demostración, el cliente recibe su puesto en la fila de espera al confirmar el pago y luego recibe los avisos de preparación, pedido listo, salida y entrega. Las filas de pedidos simulados y operativos se gestionan por separado.
- Escritorio con menú lateral fijo y desplazamiento en el panel derecho; historial, respuesta humana y respuestas preparadas en secciones desplegables. Plegar una sección conserva el borrador en edición durante la sesión.
- Catálogo para sushi: Administración crea y edita productos, categorías, composición, piezas y precio final. Permite archivar/restaurar y configurar promociones a precio fijo con vigencia opcional; cocina y atención mantienen el control de agotados.

## Demostración conjunta con el simulador

El simulador se publica por separado en [BorBP/simulador-whatsapp-copiloto](https://github.com/BorBP/simulador-whatsapp-copiloto), también privado. No forma parte del instalador ni de la base de datos de Copiloto. Para probar ambas aplicaciones, instalar primero las herramientas del apartado 1 y descargar los repositorios con **estos nombres de carpeta**:

```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\source" | Out-Null
Set-Location "$env:USERPROFILE\source"
git clone https://github.com/BorBP/copiloto-digital.git Copiloto_digital
git clone https://github.com/BorBP/simulador-whatsapp-copiloto.git Simulador_WhatsApp
Set-Location .\Copiloto_digital
if (-not (Test-Path .\scripts\demo-prepare.mjs)) {
  git fetch origin codex/simulador-pedidos-demo
  git switch --track origin/codex/simulador-pedidos-demo
}
node scripts/prepare-local.mjs
pnpm.cmd install --frozen-lockfile
docker compose up -d --wait postgres
pnpm.cmd build
node scripts/demo-prepare.mjs
Set-Location ..\Simulador_WhatsApp
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
```

Mientras el [PR #8](https://github.com/BorBP/copiloto-digital/pull/8) espera aprobación, la comprobación anterior selecciona la rama que contiene la demo cuando todavía no está en `main`. Una vez integrada, no cambia de rama. Si los clones ya existen, actualizarlos conservando los archivos privados; no repetir `git clone` sobre ellos. La estructura queda así:

```text
source/
  Copiloto_digital/
  Simulador_WhatsApp/
```

Desde `Simulador_WhatsApp`, abrir **01-Iniciar-API.cmd**, **02-Abrir-Copiloto.cmd** y **03-Abrir-Simulador.cmd**, en ese orden. Mantener la terminal de API abierta; si ya está activa, no iniciar otra. La demostración usa API **3002**, base exclusiva `copiloto_simulador_demo` y el archivo privado `Copiloto_digital/.env.demo`. Las cuentas `demo_atencion`, `demo_cocina` y `demo_admin` se generan con claves aleatorias en ese archivo. Consultarlas sólo localmente e ingresar manualmente en cada ventana; no subir ni compartir `.env.demo`.

La demo incluye rolls, handrolls, nigiri, entradas y promociones de sushi. Probar «quiero 1 promo de 30 piezas para retiro»: la promoción clásica inicial cuesta **13.900 CLP**. También se puede enviar «1 🍱 para retiro», escoger la promoción ofrecida y confirmar la interpretación. Los precios son ficticios y Administración puede cambiarlos desde Catálogo. Atención confirma el borrador, Cocina inicia preparación y marca listo; en delivery, Atención registra reparto y entrega. Los avisos llegan al simulador sin escribir otro mensaje. La [guía completa de pruebas](docs/TESTEO_SIMULADOR.md) incluye reintentos, respuesta humana, pausas y límites de los adjuntos.

Para actualizar esta demostración: cerrar las ventanas y la API, actualizar **ambos** clones con `git pull --ff-only`, instalar dependencias desde sus lockfiles, compilar Copiloto, ejecutar `node scripts/demo-prepare.mjs`, compilar el simulador y abrir de nuevo los tres accesos. Cada apertura de `02-Abrir-Copiloto.cmd` compila la interfaz actual; una ventana anterior conserva su copia hasta cerrarla. El procedimiento conserva pedidos, mensajes, cuentas y configuración privada.

El modo habitual de Copiloto usa el puerto **3001** y se instala con los pasos siguientes. No mezclar ese escritorio con la API 3002 de la demostración. Los instaladores de versiones anteriores no se actualizan al hacer `git pull`: usar los accesos desde fuentes o generar un paquete nuevo con el origen de API correspondiente.

## 1. Instalar herramientas

Usar Windows de 64 bits, procesador **x64**, con virtualización habilitada y recursos suficientes para Docker. El instalador actual de Copiloto es x64. Se recomienda Windows 11 actualizado para esta campaña.

| Orden | Herramienta | Instalación |
|---:|---|---|
| 1 | WSL 2 | Seguir la [guía de Microsoft](https://learn.microsoft.com/windows/wsl/install). Si falta, abrir PowerShell como administrador, ejecutar `wsl --install` y reiniciar cuando lo solicite. |
| 2 | Docker Desktop | Descargar [Docker Desktop para Windows x86_64](https://docs.docker.com/desktop/setup/install/windows-install/). Usar WSL 2 y **contenedores Linux**. Abrir Docker Desktop y esperar que el motor esté iniciado. |
| 3 | Git | Instalar [Git para Windows x64](https://git-scm.com/install/windows), incluyendo Git Credential Manager. |
| 4 | Node.js **24.x** | Instalar el `.msi` Windows x64 de [Node.js 24](https://nodejs.org/download/release/latest-v24.x/), con npm y PATH. El proyecto exige `>=24 <25`: seleccionar la rama 24 aunque la página principal ofrezca otra LTS. |
| 5 | pnpm **11.25.0** | Después de Node, ejecutar el comando de abajo. Es la versión fijada por el proyecto. |

Reiniciar si WSL/Docker lo solicita. Cerrar la terminal anterior y abrir una **PowerShell nueva normal** después de instalar las herramientas. Desde aquí, usar el mismo usuario de Windows con el que se probará la aplicación.

```powershell
npm.cmd install --global pnpm@11.25.0
git --version
node --version
pnpm.cmd --version
docker compose version
docker info --format '{{.OSType}}'
```

Se espera Node `v24.x`, pnpm `11.25.0`, Compose disponible y motor **`linux`**. Si Docker no responde, abrir Docker Desktop. Se utiliza el método [oficial de pnpm mediante npm](https://pnpm.io/installation), con nuestra versión explícita. Los ejemplos usan `npm.cmd` y `pnpm.cmd` para invocar directamente los ejecutables Windows.

## 2. Descargar el sistema desde main

La cuenta de GitHub del PC necesita acceso al repositorio privado. Git Credential Manager puede abrir el navegador para iniciar sesión; no se agregan tokens a la URL del clon.

```powershell
New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\source" | Out-Null
Set-Location "$env:USERPROFILE\source"
git clone --branch main https://github.com/BorBP/copiloto-digital.git Copiloto_digital
Set-Location .\Copiloto_digital
git branch --show-current
git log -1 --oneline
```

Debe mostrar `main`. Usar una carpeta local corta como la del ejemplo. Si el clon ya existe, seguir la sección de actualización y conservar `.env` y los datos. No volver a crear las ramas retiradas para instalar o probar.

Todos los comandos siguientes se ejecutan en la **raíz `Copiloto_digital`**, donde están `package.json` y `compose.yaml`.

## 3. Preparar configuración y dependencias

```powershell
node scripts/prepare-local.mjs
pnpm.cmd install --frozen-lockfile
```

El primer comando crea `.env` desde `.env.example` con contraseña aleatoria de PostgreSQL y `DATABASE_URL` consistente. Si `.env` ya existe, lo conserva. La contraseña no se muestra en consola ni se sube a Git.

| Componente | Configuración inicial |
|---|---|
| PostgreSQL | `127.0.0.1:55432`, base `copiloto_dev` del nuevo PC |
| API | `http://127.0.0.1:3001` |
| Escritorio | Se conecta a esa API local |
| Asistente/canales | Reglas locales; llamadas remotas y envíos reales desactivados |

La primera instalación descarga dependencias y Electron; necesita internet. Cada PC genera su configuración local. Para ajustes, abrir `notepad.exe .env` y mantener coherencia entre contraseña, puerto y URL. Editar la contraseña del archivo no cambia la de un volumen PostgreSQL ya creado.

## 4. Iniciar PostgreSQL y aplicar el esquema

Con Docker Desktop iniciado:

```powershell
docker compose up -d --wait postgres
docker compose ps
pnpm.cmd db:migrate
```

La base debe aparecer `healthy`. Las migraciones se aplican en orden hasta `012_order_payment_confirmation.sql`. Las ya aplicadas muestran `Sin cambios`. El volumen conserva los datos entre reinicios. La migración 012 registra la confirmación de recepción del dinero, su fecha y el usuario responsable. Los pedidos entregados antes de la actualización aparecen como **Sin registro de pago**.

## 5. Cargar productos ficticios

En este PC destinado a pruebas:

```powershell
$env:ALLOW_DEMO_SEED = 'true'
pnpm.cmd db:seed
Remove-Item Env:ALLOW_DEMO_SEED -ErrorAction SilentlyContinue
```

Se agregan diez productos demo y dos comienzan agotados para probar disponibilidad. La semilla **no crea usuarios**. Para operar con datos reales, configurar el catálogo del local por separado.

## 6. Crear usuarios y contraseñas

Ejecutar una vez por usuario. Cada comando solicita contraseña oculta; elegir una propia de **12–128 caracteres**, con mayúscula, minúscula y número. Recordar cada contraseña para el login. No hay claves predeterminadas.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\create-local-user.ps1 -Username admin -DisplayName 'Administrador de pruebas' -Role admin
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\create-local-user.ps1 -Username atencion -DisplayName 'Atención de pruebas' -Role atencion
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\scripts\create-local-user.ps1 -Username cocina -DisplayName 'Cocina de pruebas' -Role cocina
```

El helper llama a la CLI del backend y restaura sus variables temporales. `RemoteSigned` aplica sólo al proceso invocado. Si un nombre ya existe, utilizar las herramientas de soporte descritas en [operación](docs/OPERACION_CIERRE.md).

## 7. Compilar e iniciar la API

```powershell
pnpm.cmd build
pnpm.cmd --filter @copiloto/api start
```

**Dejar esta terminal abierta.** Si se cierra, el escritorio pierde conexión aunque PostgreSQL siga encendido.

Abrir otra PowerShell y comprobar:

```powershell
Set-Location "$env:USERPROFILE\source\Copiloto_digital"
Invoke-RestMethod 'http://127.0.0.1:3001/ready'
```

Debe devolver `status: ready` y `database: connected`. `/ready` comprueba conexión, migraciones/checksums y configuración inicial; `/health` por sí solo sólo comprueba que responde el proceso.

## 8. Abrir el escritorio o instalar el ejecutable

En ambos casos, API y PostgreSQL deben seguir activos.

**Desde el código compilado**, en la segunda terminal:

```powershell
pnpm.cmd --filter @copiloto/desktop start
```

**Mediante instalador o portable:**

1. Descargar `Copiloto-Digital-0.1.0-x64-setup.exe` y `manifest.json` del candidato indicado en el [informe de seguridad](docs/SEGURIDAD_SISTEMA.md) o en [Releases](https://github.com/BorBP/copiloto-digital/releases). Los borradores requieren una cuenta con acceso. También están los artefactos `windows-preview-*` del [workflow CI](https://github.com/BorBP/copiloto-digital/actions) de `main`.
2. Revisar en el manifiesto que `apiOrigin` sea `http://127.0.0.1:3001` para esta instalación autónoma y que el paquete corresponda al código de aplicación integrado en `main`. Si su commit es anterior, comprobar en el historial qué cambió desde ese commit; si cambió la aplicación, generar el paquete actualizado. Una consolidación de ramas o un cambio sólo documental no regenera el ejecutable por sí mismo.
3. Comparar su SHA-256 con la entrada del archivo en el manifiesto:

```powershell
Get-FileHash "$env:USERPROFILE\Downloads\Copiloto-Digital-0.1.0-x64-setup.exe" -Algorithm SHA256
```

4. Ejecutar el instalador, instalar para el usuario actual y abrir **Copiloto Digital**. Este candidato no tiene firma de editor; verificar origen y hash. Si Windows impide ejecutarlo, registrar el mensaje para la campaña, sin desactivar la protección del equipo.
5. Para portable, abrir el archivo terminado en `-portable.exe`, también verificando el hash. Para generar ambos en este PC, ejecutar `pnpm.cmd package:windows`; aparecen en `release/<versión>-<identificador>/`.

Ingresar como `atencion`, `cocina` o `admin`, usando la contraseña creada en el paso 6. La pantalla de acceso muestra la dirección del servidor.

## 9. Prueba de aceptación en el nuevo PC

| Orden | Usuario | Acción | Resultado esperado |
|---:|---|---|---|
| 1 | Atención | Crear pedido de retiro y guardar borrador. | Se conserva; todavía no aparece en cocina. |
| 2 | Atención | Editar cantidades, revisar el importe, confirmar el pedido y pulsar **Pagado** al recibir el dinero. | Total recalculado y preparación habilitada. |
| 3 | Cocina | Cerrar sesión anterior, ingresar como cocina, preparar y marcar listo. | Acciones limitadas al rol. |
| 4 | Atención | Pulsar **Marcar entregado** cuando se entregue el pedido. | Estado final, confirmación de pago y responsable en el historial. |
| 5 | Atención | Crear otro borrador y rechazarlo con motivo. | Rechazado con historial, sin preparación. |
| 6 | Atención/admin | Agotar un producto y tratar de confirmar un borrador que lo contenga. | Confirmación bloqueada hasta resolver disponibilidad. |
| 7 | Atención | Abrir formulario, detener API con `Ctrl+C` en su terminal y volver a iniciarla. | Desconexión visible, sin afirmar guardado; recuperación al regresar API. |
| 8 | Cualquiera | Cerrar/reabrir escritorio; iniciar Docker/API si se reinició Windows. | Persisten pedidos guardados y se solicita login. |

El cierre advierte sobre formulario no guardado. Una operación enviada cuyo resultado es incierto conserva su solicitud en el perfil local, asociada al mismo usuario y API, para reintento explícito. Comprobar el resultado antes de recrear un pedido.

Registrar commit de `git log -1`, hash/versión del paquete, Windows, paso, resultado y captura si falla. Esta evidencia permite cerrar la instalación limpia pendiente. Los resultados del PC del desarrollador no certifican el equipo nuevo.

## 10. Uso diario y actualización

Tras reiniciar Windows, abrir Docker Desktop. En una terminal del proyecto:

```powershell
docker compose up -d --wait postgres
pnpm.cmd --filter @copiloto/api start
```

Abrir Copiloto desde su acceso directo o iniciar el escritorio compilado en otra terminal. No repetir preparación de `.env`, semilla ni usuarios.

Para actualizar, cerrar escritorio/API y conservar un respaldo si hay datos importantes. Revisar primero `git status`: guardar y revisar los cambios propios antes de cambiar de rama. Conservar `.env`, los demás archivos privados de configuración y el volumen PostgreSQL.

Los comandos siguientes también permiten actualizar un clon antiguo descargado con `--single-branch test`: amplían las ramas que ese clon consulta y eliminan sólo referencias remotas obsoletas, sin borrar archivos privados ni ramas locales.

```powershell
git remote set-branches origin '*'
git fetch origin --prune
git switch main
git pull --ff-only origin main
pnpm.cmd install --frozen-lockfile
pnpm.cmd db:migrate
pnpm.cmd build
```

Reiniciar API y escritorio; si se usa instalador, instalar el paquete correspondiente. No copiar `.env.example` sobre un `.env` existente ni repetir semilla/usuarios para actualizar. Si Git informa divergencia, revisar el historial con el equipo antes de continuar. `docker compose stop postgres` conserva el volumen. **No usar `down -v`** para actualizar o resolver errores: elimina los datos del volumen.

## Resolver problemas frecuentes

| Síntoma | Revisión |
|---|---|
| `node`/`git`/`pnpm.cmd` no se reconoce | Abrir terminal nueva tras instalar y verificar PATH. |
| Error de versión | Node **24.x**, pnpm **11.25.0** y lockfile del repositorio. |
| Git devuelve repositorio no encontrado/403 | Comprobar acceso al repositorio privado y cuenta autenticada. |
| Docker no conecta | Abrir Docker Desktop; revisar WSL 2, virtualización y motor Linux. |
| PostgreSQL rechaza contraseña | Revisar `.env`; un volumen existente conserva la contraseña con la que fue creado. No borrar datos para corregirla. |
| Puerto 55432/3001 ocupado | Cerrar instancia duplicada o configurar puertos coherentes. Cambiar origen del escritorio requiere recompilar. |
| `/ready` devuelve 503 | Comprobar `docker compose ps`, migraciones y que código/esquema correspondan al mismo candidato. |
| Login falla | Crear cuentas del paso 6 y usar sus contraseñas. La semilla no crea usuarios. |
| Otro PC no ve los mismos pedidos | Esta guía crea una base independiente. Para compartir, configurar backend común HTTPS y paquete para ese origen; `127.0.0.1` apunta a cada PC. |
| Falla descarga de Electron | Comprobar conexión/proxy y repetir instalación desde lockfile, conservando seguridad del equipo. |

## Canales y documentación

Para la demostración con clientes virtuales usar la [guía conjunta del simulador](docs/TESTEO_SIMULADOR.md). El proyecto independiente está en la carpeta hermana `Simulador_WhatsApp`; el perfil del Copiloto utiliza API `127.0.0.1:3002`, base exclusiva y `.env.demo` privado, conservando el entorno habitual. Incluye conversación bidireccional y respuesta humana exclusivamente simulada.

Los proveedores reales y LLM remoto están desactivados por defecto. El PC puede probar pedidos, cocina, catálogo y simulaciones sin accesos externos. La recepción real requiere cuentas, local autorizado, backend HTTPS y mapping; consultar la [guía de conectores](docs/INTEGRACIONES_MARKETPLACES.md).

- [Avance técnico y evidencias](docs/AVANCE_TRAMO1_BORIS.md).
- [Tramo 2: alcance implementado y validaciones pendientes](docs/AVANCE_TRAMO2_BORIS.md).
- [Piloto, indicadores, contingencias y demo](docs/PILOTO_Y_OPERACION.md).
- [Activación real de WhatsApp, Uber Eats y PedidosYa](docs/ACTIVACION_CANALES.md).
- [Evaluación del asistente local y remoto](docs/EVALUACION_ASISTENTE.md).
- [Grabación de la demo sintética](docs/GRABAR_DEMO.md).
- [Revisión de seguridad, correcciones y pruebas de ataque](docs/SEGURIDAD_SISTEMA.md).
- [Operación, respaldo y backend HTTPS](docs/OPERACION_CIERRE.md).
- [API y permisos](docs/API_BORIS.md).
- [Catálogo editable de sushi y promociones](docs/CATALOGO_SUSHI.md).
- [Escritorio y otra dirección de API](apps/desktop/README.md).
- [Plan de cierre de Boris](docs/PLAN_CIERRE_BORIS_DOS_TRAMOS.md).
- [Pruebas integrales](docs/PRUEBA_INTEGRAL.md).
- [Flujo del equipo en GitHub](docs/EQUIPO_GITHUB.md).

Para desarrollo: `pnpm.cmd check`. Integración, E2E y recuperación requieren `TEST_DATABASE_URL` explícita de pruebas y permisos adecuados; consultar las guías antes de ejecutarlos y mantenerlos separados de datos operativos. Los resultados se conservan por candidato en los avances de cada tramo; no certifican la instalación limpia de este PC nuevo.

Para revisar configuración sin contactar proveedores: `pnpm.cmd check:integrations`. Su salida `2` indica que falta validación externa, aunque las variables estén completas. Para preparar las seis métricas: `pnpm.cmd pilot:report template --context restaurant`; la plantilla requiere observaciones del personal antes de registrarla. El selector **Métricas** del escritorio permite revisar períodos, excluir simulaciones y exportar CSV.

Git conserva sólo `.env.example`. No versionar contraseñas, tokens, respaldos ni datos reales de clientes.

Los helpers de esta guía se verificaron en una carpeta y una base temporales: generación de configuración, conservación de `.env` existente, creación de cuenta mediante el prompt seguro y login posterior. [Evidencia del ensayo](docs/evidencias/instalacion-local-helpers.json). Ese ensayo no sustituye la campaña manual en el nuevo PC.
