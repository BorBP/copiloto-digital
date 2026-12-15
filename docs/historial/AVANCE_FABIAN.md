# Avance de Fabián: escritorio, atención y cocina

Verificado el 27 de octubre de 2026. Rama local: `feature/desktop-kitchen`.

## Base de Boris revisada

Se clonó el repositorio por SSH. `main`, `dev` y la rama remota de escritorio apuntaban a `7428bb0`; el avance del backend estaba en `origin/feature/db-orders`, commit `95c2d90`, todavía separado de las ramas de integración. Se incorporó esa base por fast-forward únicamente a la rama local de escritorio, para trabajar con sus endpoints. No se modificaron ramas remotas.

El código revisado implementa autenticación con sesiones de ocho horas, permisos en servidor, catálogo, borradores, confirmación humana, estados, historial, deduplicación, versiones, conversaciones y configuración del asistente. Las migraciones se aplicaron sobre PostgreSQL 18 temporal, separado de cualquier base existente.

Las 20 pruebas de integración existentes aprobaron sin omisiones. Cubren transacciones y rollback, precios calculados en servidor, duplicados, confirmaciones concurrentes, agotados, cambios de precio, permisos, mensajes y revocación de sesiones. No se encontró un bloqueo para conectar el escritorio. Esto no certifica conexiones reales de canales, respaldo/restauración, operación productiva ni integración aprobada en `dev`.

## Implementación de escritorio

- Inicio/cierre de sesión con token solo en memoria; reautenticación conserva el formulario para el mismo usuario. Otro usuario obtiene un espacio nuevo.
- API configurable por `VITE_API_URL`; CSP permite el origen configurado, manteniendo sandbox, aislamiento y bloqueo de navegación de Electron.
- Atención: filtro por canal, conversaciones, mensajes como texto, toma humana y reactivación explícita.
- Pedidos: productos, cantidades, observaciones por línea y pedido, retiro/delivery, dirección e identidad externa opcional; creación y edición de borradores.
- Resumen con precios y total del servidor y confirmación explícita. Agotados bloquean confirmar; cambios de precio requieren recalcular y revisar nuevamente.
- Cocina: confirmado, preparando, listo y entregado, con canal, antigüedad, entrega y observaciones. Cocina solo inicia preparación y marca listo; atención/admin marca entregado.
- Disponibilidad y pausa global guardadas en la API.
- Refresco automático y manual, lectura de todas las páginas y aviso de datos desactualizados.
- Doble clic bloqueado; una operación incierta conserva cuerpo, UUID y versión. Su reintento reutiliza la misma solicitud y bloquea otras escrituras hasta resolverla. Un `409` exige revisión de los datos actuales.

## Evidencia

| Comprobación | Resultado |
|---|---|
| `pnpm typecheck` | Aprobado en contratos, API y escritorio. |
| `pnpm test` | 39 aprobadas: 15 contratos, 15 API y 9 escritorio. |
| `pnpm build` | Contratos, API, renderer y proceso principal de Electron compilados. |
| `pnpm test:integration` con `TEST_DATABASE_URL` temporal | 20 aprobadas; ninguna omitida. |
| Interfaz con API y PostgreSQL reales | Crear borrador con dos completos y observación, comprobar que no entra a cocina, editar a tres unidades y revisar total de $8.400. |
| Confirmación y cocina | Confirmar explícitamente; entrar como cocina, iniciar preparación y marcar listo; entrar como atención y marcar entregado. |
| Permisos en UI | Cocina no muestra Atención ni la acción de marcar entregado. El servidor también lo comprueba en sus pruebas. |
| Catálogo y asistente | Marcar agotado, comprobar persistencia al cambiar de usuario, tomar conversación y activar pausa global. |
| Mensajes | Una etiqueta HTML se muestra como texto literal, sin ejecutarse. |
| Sesión expirada | Revocar la sesión ficticia, reingresar con el mismo usuario y comprobar conservación exacta de las observaciones sin guardar. |
| Desconexión durante guardado | Pausar la API temporal durante 40 segundos; comprobar aviso de resultado incierto, datos desactualizados y formulario conservado. Reanudar y reintentar la misma operación; consulta SQL confirma exactamente un pedido con las notas de esa prueba. |

Se utilizaron usuarios, catálogo, mensajes y pedidos ficticios en una base temporal. No hubo conexiones con proveedores reales. Se comprobó el renderer a 1280 × 850, tamaño inicial de Electron. La compilación no equivale a probar el ejecutable de Windows.

![Recorrido completo hasta entregado](../capturas/cocina-fabian.jpg)

## Pendientes

- Generar instalador Windows y probar arranque, instalación limpia y recorrido completo en Windows (B05/B07).
- Ensayo supervisado con equipo o personal del local y manual final de entrega (B06/B07).
- Conectar y evaluar adaptadores/LLM de Sebastián. La pausa/toma humana guarda los controles que esos adaptadores deben respetar; no acredita envío automático.
- Revisión cruzada, CI remoto y promoción por PR a `dev`, `test` y `main`.
- Formularios no guardados y operaciones pendientes viven en memoria: se conservan ante desconexión o reautenticación en la misma ventana, pero no al cerrar/reiniciar. Los pedidos guardados permanecen en PostgreSQL.
