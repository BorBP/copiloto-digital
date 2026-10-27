# Trabajo en equipo con GitHub

Esta guía define el flujo de trabajo del Copiloto Digital. Repositorio privado: https://github.com/BorBP/copiloto-digital. El propietario debe dar acceso a cada integrante antes de que pueda clonarlo.

## Ramas y responsabilidades

Las ramas parten del mismo commit inicial para que todos dispongan de contratos, estructura y herramientas comunes. Su contenido se separa a medida que se integran cambios. Los nombres y responsables son una asignación provisional tomada del plan; el equipo puede ajustarla según su experiencia.

| Rama | Responsable | Uso |
|---|---|---|
| `main` | Equipo | Versión entregable aprobada. |
| `dev` | Equipo | Integración cotidiana del desarrollo. |
| `test` | Equipo | Candidato que se somete a validación. |
| `feature/db-orders` | Boris | PostgreSQL, API, pedidos, integridad y permisos. |
| `feature/desktop-kitchen` | Fabián | Electron, atención, catálogo y tablero de cocina. |
| `feature/channels-llm` | Sebastián | Adaptadores de canales, asistente, derivación y evaluación. |

```text
feature/* o fix/* → PR a dev → PR a test → PR a main
```

Cada desarrollador trabaja en su propio clon, preferentemente fuera de carpetas sincronizadas. Una carpeta compartida en OneDrive no permite trabajar simultáneamente en ramas distintas: cambiar la rama cambia los archivos de esa carpeta para todos los procesos que la utilizan. Compartir el trabajo mediante commits, push y pull requests.

## Preparar el clon de cada integrante

Ejecutar una vez en la carpeta personal elegida:

```powershell
git clone https://github.com/BorBP/copiloto-digital.git Copiloto_digital
Set-Location Copiloto_digital
git fetch origin
```

Configurar la identidad real de cada integrante antes de su primer commit. No utilizar la identidad de otra persona:

```powershell
git config user.name "Nombre del integrante"
git config user.email "correo del integrante o correo privado de GitHub"
```

Elegir solo la rama correspondiente; no ejecutar las tres alternativas seguidas:

```powershell
# Boris
git switch --track origin/feature/db-orders

# Fabián
git switch --track origin/feature/desktop-kitchen

# Sebastián
git switch --track origin/feature/channels-llm
```

Si la rama local ya existe, usar `git switch <nombre-de-rama>`. Continuar con [la preparación del entorno](PRIMEROS_PASOS.md).

## Rutina diaria

Al iniciar, revisar si hay cambios locales antes de cambiar de rama o incorporar trabajo:

```powershell
git status
git fetch origin
git switch feature/db-orders
git pull --ff-only
git merge origin/dev
```

El ejemplo usa la rama de Boris; cada integrante sustituye su nombre de rama. `pull --ff-only` incorpora el avance de la misma rama remota sin generar un merge inesperado. `merge origin/dev` incorpora los cambios aprobados del resto del equipo. Si aparece un conflicto, revisar los archivos con el autor del cambio, resolverlos y ejecutar las verificaciones antes de confirmar la resolución.

Si `pull --ff-only` informa divergencia, detener esa operación, inspeccionar `git log --oneline --graph --all` y acordar la integración. No resolver mediante `reset --hard` o force push.

Trabajar en cambios pequeños y comprobables. Antes de subirlos:

```powershell
pnpm typecheck
pnpm test
pnpm build
git status
git diff
```

Añadir únicamente los archivos del cambio. Por ejemplo, para una tarea del backend:

```powershell
git add apps/api packages/contracts db
git diff --cached
git commit -m "feat: agregar validación de borradores"
git push -u origin feature/db-orders
```

Crear en GitHub un pull request con base `dev` y compare `feature/db-orders`. Para los otros módulos, usar sus ramas. Después del primer push con `-u`, basta `git push`.

El lockfile se guarda junto con cualquier cambio de dependencias. Revisar `.env`, claves, conversaciones reales, volcados de base de datos y archivos temporales antes de confirmar: no deben formar parte del commit.

## Revisión y promoción de versiones

Cada pull request incluye:

- Problema y comportamiento esperado.
- Cambios realizados y vínculo a la tarea o issue.
- Pasos concretos para probar y resultado observado.
- Migraciones o configuración necesarias.
- Limitaciones, simuladores utilizados y pendientes.

Otro integrante revisa el cambio y verifica que las comprobaciones requeridas pasen. El autor atiende las observaciones antes del merge. Los cambios de contratos y base de datos se coordinan primero para evitar que los módulos evolucionen con campos incompatibles.

Para validar un hito:

1. Integrar los PR aprobados en `dev`.
2. Abrir PR de `dev` a `test` y anotar el commit candidato.
3. Comprobar instalación, migraciones, pruebas y recorrido de atención a cocina.
4. Si hay errores, corregirlos en `fix/<tarea>` desde `dev`, integrar a `dev` y promover otra vez a `test`.
5. Con el candidato aprobado, abrir PR de `test` a `main`.
6. Etiquetar la entrega aprobada, por ejemplo `v0.1.0`, y documentar lo que funciona.

Durante el cierre, `dev` también recibe únicamente correcciones del candidato. No mantener arreglos exclusivos de `test`. Usar merges entre las ramas permanentes para conservar la relación entre commits y volver a comprobar el candidato después de cada modificación.

El nombre `test` identifica una rama; las pruebas deben ejecutarse mediante los scripts y workflows del repositorio.

## Protección de ramas

La persona administradora configura reglas o rulesets de GitHub para `main`, `dev` y `test` cuando el plan y los permisos del repositorio lo permitan:

- Exigir pull request y al menos una aprobación de otra persona.
- Exigir comprobaciones de CI disponibles y satisfactorias.
- Impedir eliminación y force push en las ramas permanentes.
- Limitar cambios directos y documentar cualquier excepción necesaria.

La existencia de este archivo no activa las protecciones. Deben comprobarse en la configuración del remoto. Si el plan no permite aplicarlas automáticamente, mantener el procedimiento de revisión y registrar la aprobación en cada PR.

## Primer trabajo por integrante

| Integrante | Tarea inicial | Evidencia para el PR |
|---|---|---|
| Boris | Revisar migración inicial, contrato de pedidos y estado de salud del backend. | Migración reproducible y comprobación de la API. |
| Fabián | Revisar arranque de Electron y navegación de Atención, Cocina y Catálogo. | Ventana ejecutable y capturas de las vistas. |
| Sebastián | Preparar eventos ficticios de canales y reglas de derivación del asistente. | Entradas de prueba, salida esperada y distinción entre simulación e integración real. |

Consultar el [plan de trabajo](../PLAN_TRABAJO_COPILOTO_DIGITAL.md) para criterios de aceptación y cronograma.
