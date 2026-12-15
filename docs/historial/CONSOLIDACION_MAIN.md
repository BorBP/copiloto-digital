# Consolidación del repositorio en main

Fecha: **9 de noviembre de 2026**, America/Santiago. Por instrucción de Boris, `main` reúne el trabajo de todas las ramas anteriores y queda como única rama local y remota al cerrar la consolidación. El código de aplicación se mantiene en `2929fec`; los cambios de esta consolidación actualizan documentación y CI.

Las diez puntas remotas anteriores son ancestros de `11ca8e7a0bbff19e89e1663dc28499c5662e0932`: **cero commits exclusivos y cero conflictos**. Se conserva todo su historial al publicar ese candidato y esta actualización sobre `main`. No se hace squash ni se descartan commits.

## Referencias anteriores

| Rama anterior | Commit conservado en el historial |
|---|---|
| `codex/auditoria-seguridad` | `b6243217b9c25b5c7aa3ae8aab6bbc3b210f233f` |
| `codex/boris-cierre-tecnico` | `6f90a1f4537a1ed3069135eefc1ee881506d37cc` |
| `codex/boris-validacion-entrega` | `11ca8e7a0bbff19e89e1663dc28499c5662e0932` |
| `codex/integrate-backend-desktop` | `08624f031bc1d9474b26c63a516a39c08fa800d7` |
| `dev` | `30985f7407a81be41b2009be77f6ead2887418b5` |
| `feature/channels-llm` | `065e3ff4169a714af9e8c25cf58702f71aaae9f5` |
| `feature/db-orders` | `088794be0e3a3457877e3282325e3881f2ba564f` |
| `feature/desktop-kitchen` | `d0ed46ffd8fe69a3a3cf546099aab8eb7d85876b` |
| `main` | `7428bb02e55c611c5bef5247f7826878768aef1b` |
| `test` | `93e6b3de8f24a91070c5d431c16b6f62807253f8` |

## Respaldo y publicación

Antes del cambio se creó y verificó un bundle completo en `tmp/main-consolidation-backup/repositorio-antes.bundle`. El inventario y las protecciones originales se guardaron junto a él en `ramas-y-protecciones.json`; son archivos locales ignorados, sin copiar `.env` ni datos PostgreSQL. El bundle conserva las referencias Git anteriores y permite recuperar sus puntas si hace falta. No sustituye al respaldo de la base de datos.

La publicación usa **`git push --force-with-lease` con el SHA anterior de main explícito**. Esto comprueba que nadie haya cambiado la rama entre la revisión y el push. La excepción administrativa y el permiso de force push se aplican sólo durante esta operación; la protección original de `main` se restaura inmediatamente. `dev` y `test` se retiran junto con sus reglas, después de comprobar que todas las ramas están contenidas en `main`. Las eliminaciones remotas se hacen en una operación atómica, con comprobación del SHA de cada rama.

Los PR #2, #3, #4 y #6 conservan el historial de trabajo que ya forma parte de main. Las referencias a dev/test y a aprobaciones pendientes en avances, planes y evidencias anteriores describen el estado de esas campañas; el flujo vigente es el de [EQUIPO_GITHUB.md](../EQUIPO_GITHUB.md).

## Validación y alcance

El código conserva los resultados del [informe de seguridad](../SEGURIDAD_SISTEMA.md): 152 unitarias, 106 comprobaciones PostgreSQL, 23 E2E funcionales, 5 E2E de seguridad, 4 controles de dependencias y recuperación de 22 tablas. El CI de quality se comprueba sobre el commit consolidado antes de publicarlo. El workflow genera paquetes Windows al recibir cambios en main.

La ubicación en main no acredita activación productiva: continúan pendientes servidor HTTPS, accesos de proveedores, instalación en otro PC y piloto del restaurante.
