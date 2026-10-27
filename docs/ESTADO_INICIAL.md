# Estado de la base del proyecto

Preparación inicial: 27 de octubre de 2026.

Repositorio privado: https://github.com/BorBP/copiloto-digital.

## Implementado

- Workspace pnpm con contratos comunes, API y aplicación de escritorio.
- Tres vistas navegables con datos ficticios: Atención, Cocina y Catálogo.
- API `/health` y `/ready`; esta última comprueba la conexión con PostgreSQL.
- Esquema inicial de productos, pedidos y líneas con restricciones y deduplicación.
- Migrador transaccional, control de cambios de migraciones y semilla de diez productos ficticios.
- PostgreSQL 18 local mediante Compose, disponible en `127.0.0.1:55432`.
- Plantillas de tareas y PR, y workflow CI para tipos, pruebas, migraciones y compilación.

## Verificación local realizada

| Comprobación | Resultado |
|---|---|
| Instalación desde lockfile | Correcta con `pnpm install --frozen-lockfile`. |
| TypeScript | Sin errores en los tres paquetes. |
| Pruebas unitarias | Ocho aprobadas: cuatro de contratos y cuatro de API. |
| PostgreSQL | Migración aplicada y semilla cargada en desarrollo. |
| Integración PostgreSQL | Una prueba aprobada en `copiloto_test`: rechazo de identidad externa duplicada; transacción revertida. |
| Compilación | API, contratos y escritorio compilados. |
| Renderer Electron | Tres vistas cargadas y navegación comprobada en ventana de prueba oculta, sin errores de renderer. |

La configuración local utiliza una contraseña aleatoria en `.env`, excluido de Git. Cada integrante debe crear su configuración propia a partir de `.env.example`.

## Próximo desarrollo

Esta es la base compartida para empezar las tareas en paralelo. Quedan pendientes endpoints de negocio, autenticación, persistencia desde la interfaz, confirmación humana completa, cocina conectada, adaptadores reales, asistente LLM e instalador Windows. Las vistas iniciales no reciben pedidos reales.

Las asignaciones son provisionales: Boris en `feature/db-orders`, Fabián en `feature/desktop-kitchen` y Sebastián en `feature/channels-llm`.

Los accesos de colaboradores requieren sus usuarios de GitHub. Las protecciones y el resultado de CI remoto deben comprobarse en GitHub; disponer del archivo de workflow no demuestra que la ejecución remota haya aprobado.
