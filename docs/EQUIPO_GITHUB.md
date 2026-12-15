# Trabajo en equipo con GitHub

El [repositorio de Copiloto Digital](https://github.com/BorBP/copiloto-digital) usa **`main` como única rama permanente**. Todo el trabajo anterior de backend, escritorio, canales, cierre técnico y seguridad se consolidó allí. Las antiguas ramas `dev`, `test`, `feature/*` y `codex/*` se retiraron; no recrearlas para continuar el trabajo.

`main` contiene el candidato técnico integrado. Esto no certifica una versión productiva: siguen pendientes la instalación en otro PC, el servidor HTTPS, la activación de WhatsApp/Uber Eats/PedidosYa y el piloto del restaurante. Las evidencias anteriores conservan sus commits y nombres de rama como referencias históricas.

## Flujo actual

```text
main → rama temporal para una tarea → PR a main → revisión + quality → merge → borrar rama temporal
```

Las ramas temporales se crean sólo cuando haya una tarea nueva. No existe una etapa permanente `dev` o `test`: las pruebas se ejecutan mediante los scripts y CI del repositorio. `main` sigue siendo el punto común para instalar, probar y comenzar la siguiente tarea.

Cada integrante trabaja en **su propio clon**, preferentemente fuera de carpetas sincronizadas. Una carpeta compartida en OneDrive no permite trabajar simultáneamente en ramas distintas: cambiar de rama cambia los archivos de esa carpeta para todos los procesos que la utilizan. Compartir el trabajo mediante commits, push y pull requests.

## Preparar el clon de cada integrante

Para subir ramas, la cuenta de GitHub necesita acceso como colaborador. Ejecutar una vez en una carpeta personal:

```powershell
git clone --branch main https://github.com/BorBP/copiloto-digital.git Copiloto_digital
Set-Location Copiloto_digital
git branch --show-current
```

Debe mostrar `main`. Configurar la identidad real antes del primer commit:

```powershell
git config user.name "Nombre del integrante"
git config user.email "correo del integrante o correo privado de GitHub"
```

Continuar con la [instalación y configuración del README](../README.md). Cada PC conserva su propio `.env`; las credenciales no se incorporan al repositorio ni al ejecutable del escritorio.

## Actualizar un clon anterior

Antes de cambiar de rama, revisar y guardar los cambios propios. No eliminar una rama local que tenga trabajo sin incorporar.

```powershell
git status
git remote set-branches origin '*'
git fetch origin --prune
git switch main
git pull --ff-only origin main
```

`set-branches` permite consultar `main` y futuras ramas temporales incluso si el clon se creó antes con `--single-branch test`. `fetch --prune` retira referencias a ramas remotas borradas; no elimina ramas locales ni archivos privados. Conservar `.env`, respaldos y datos PostgreSQL. Si `pull --ff-only` informa divergencia, inspeccionar el historial con el equipo antes de continuar.

## Desarrollar una tarea nueva

Partir de `main` actualizada y crear una rama temporal con nombre de tarea. El ejemplo usa `codex/ajuste-pedido`; cada tarea utiliza un nombre nuevo:

```powershell
git switch main
git pull --ff-only origin main
git switch -c codex/ajuste-pedido
```

Mantener los cambios pequeños y comprobables. Antes de subirlos:

```powershell
pnpm.cmd check
git status
git diff
```

Ejecutar además las pruebas de integración/Electron/recuperación que correspondan al cambio, usando una base de pruebas y sin contactar proveedores reales por defecto. Añadir únicamente los archivos de la tarea; por ejemplo:

```powershell
git add apps/api packages/contracts db
git diff --cached
git commit -m "fix: validar cantidades del pedido"
git push -u origin codex/ajuste-pedido
```

Revisar el contenido de `git diff --cached` antes del commit. Guardar el lockfile con los cambios de dependencias. No incluir `.env`, tokens, conversaciones reales, volcados, respaldos ni temporales.

Crear un pull request con **base `main`** y la rama temporal como comparación. Si `main` avanzó mientras se trabajaba, incorporar sus cambios en la rama de la tarea, resolver conflictos y repetir las verificaciones afectadas:

```powershell
git fetch origin
git merge origin/main
```

La publicación habitual se hace por PR. No resolver divergencias mediante `reset --hard` ni force push sobre `main`; la consolidación solicitada es una operación excepcional, no el flujo diario.

## Revisión y cierre de la tarea

Cada PR describe el problema, el comportamiento resultante, la validación realizada, las migraciones/configuración necesarias y las limitaciones. Identificar expresamente los simuladores usados y las pruebas reales pendientes.

Para fusionar a `main` se requiere:

- **Una aprobación de otro colaborador.** El autor atiende las observaciones antes del merge.
- **El check `quality` aprobado**, con la rama actualizada según la protección del repositorio.
- Las verificaciones adicionales que correspondan al cambio, con resultados y evidencia en el PR.

Coordinar primero los cambios de contratos y base de datos para que API y escritorio mantengan los mismos campos y estados.

Después del merge, borrar la rama remota temporal desde el PR y actualizar el clon:

```powershell
git switch main
git pull --ff-only origin main
git fetch origin --prune
git branch -d codex/ajuste-pedido
```

Si Git impide borrar la rama local por considerarla sin integrar, revisar el commit/PR antes de eliminarla; puede haber trabajo pendiente o un merge por squash. No mantener ramas permanentes por integrante ni volver a abrir las ramas históricas.

## Protección de main y entregas

Mantener en GitHub la revisión de un colaborador, el check obligatorio `quality`, las restricciones de actualización y la prohibición de force push/eliminación para `main`. La documentación no activa esas reglas: el administrador debe comprobarlas en el remoto y restaurarlas al terminar cualquier excepción autorizada.

Las versiones se identifican mediante commits, tags y releases con su manifest de paquete. Etiquetar una entrega estable sólo después de aceptar las pruebas del entorno correspondiente. La presencia del código en `main`, un CI aprobado o un instalador generado no sustituye las pruebas del nuevo PC, HTTPS, proveedores y piloto real.

## Responsabilidad por módulos

| Integrante | Área de referencia                                                 |
| ---------- | ------------------------------------------------------------------ |
| Boris      | PostgreSQL, API, pedidos, permisos, operación e integración final. |
| Fabián     | Electron, atención, catálogo y tablero de cocina.                  |
| Sebastián  | Canales, asistente, derivación y evaluación.                       |

La asignación de módulos no implica ramas permanentes. Cada nueva tarea sigue el mismo PR a `main`. Consultar el [plan de trabajo](historial/PLAN_TRABAJO_COPILOTO_DIGITAL.md), el [avance del tramo 2](historial/AVANCE_TRAMO2_BORIS.md) y el [informe de seguridad](SEGURIDAD_SISTEMA.md) para los pendientes funcionales y sus evidencias.
