# Desarrollo del tramo 1 — Boris

Fecha: **2 de noviembre de 2026**. Rama: `codex/boris-cierre-tecnico`. Código de aplicación: **`2d6ce2674987e218b0a275026aa7329b58a64ec9`**.

Se implementó y verificó el candidato técnico del primer tramo. La activación de proveedores, el despliegue del host definitivo y la instalación en otro Windows tienen evidencia independiente pendiente. Este documento actualiza el estado de ejecución del [plan de dos tramos](PLAN_CIERRE_BORIS_DOS_TRAMOS.md); la [revisión anterior](REVISION_SISTEMA_2026-11-02.md) describe los hallazgos antes de estas correcciones.

## Cambios disponibles

- Rechazo/cancelación con motivo, historial y restricciones de rol en escritorio.
- Diario local de operaciones inciertas, antes del envío HTTP, separado por usuario/origen y sin tokens; cierre protegido y recuperación explícita tras reinicio.
- Fallos de mensajes y marketplaces visibles; derivación humana sin repetir una llamada LLM y recuperación de eventos externos.
- Migración `005_marketplaces.sql`: inbox oficial, pedidos/snapshot, mappings, comandos y auditoría. Son **20 tablas** contando `schema_migrations`.
- Conectores de Uber Eats y PedidosYa: autenticación, validación de local, recepción persistida antes del acuse, normalización y comandos comerciales documentados.
- Importación automática a borrador cuando todo producto/modificador está vinculado; desconocidos quedan íntegros en revisión, sin comanda parcial.
- Importe original del proveedor separado de la valoración interna. Aceptación comercial comprobada y revisión humana obligatorias antes de confirmar cocina.
- Guardias contra comandos obsoletos, cruce de entornos/locales, cambios/cancelaciones externos y reenvíos comerciales inciertos. Conciliación administrativa auditada.
- Readiness con migraciones/checksums, herramientas de cuentas, permisos PostgreSQL separados, copia/retención de respaldos y scripts para programarlos.
- Dockerfile Linux validado, configuración separada de despliegue con Caddy HTTPS e instalador NSIS/portable con manifiesto de integridad.
- CI para la rama `codex/**` y job Windows que adjunta paquetes preview al workflow.

## Estado de tareas

| Tarea | Estado de ejecución | Resultado / cierre pendiente |
|---|---|---|
| C1.1 | Topología preparada | Escritorio + backend/proxy HTTPS documentados; dominio/host definitivo aún por configurar. |
| C1.2 | Configuración preparada; alta externa pendiente | Nombres de credenciales y programas oficiales documentados; no se solicitaron ni concedieron cuentas durante el desarrollo. |
| C1.3 | Publicación en rama de cierre | Candidato reúne backend, escritorio y canales; promoción a ramas protegidas conserva requisitos existentes. |
| C1.4 | Implementado y verificado | Rechazo, cancelación e historial; estados internos y externos separados. |
| C1.5 | Implementado y verificado | Reintento tras interrupción conserva identidad de operación; prueba S18. |
| C1.6 | Implementado y verificado | Inbox, fallos, recuperación y estados inciertos visibles; conciliación por API administrativa. |
| C1.7 | Herramientas implementadas y probadas | Esquema, soporte de cuentas, permisos y respaldo verificados en fixtures. Aplicar cuentas/rol/tarea de respaldo en el host definitivo. |
| C1.8 | Implementado y verificado | Mapeo de productos/modificadores y snapshot financiero independiente; sin confirmación automática. |
| C1.9 | Recepción/detalle/aceptación/rechazo implementados | Adaptador y dominio probados con HTTP controlado. Uber `ready` no se habilita sin verificar capacidad oficial; activación/E2E real pendientes. |
| C1.10 | Implementado para contrato POS documentado | JWT, recepción, callbacks permitidos y estados probados; validar contrato/local concedido y activación real. |
| C1.11 | Implementado y verificado | Casos de seguridad, dinero, duplicados, cambios, cancelación, carreras, entornos y recuperación. |
| C1.12 | Instalador e infraestructura generados | NSIS, portable y API Linux construidos. Preview sin firma, API local; configurar URL HTTPS al distribuir para host remoto. |
| C1.13 | Regresión aprobada en equipo de desarrollo | 20 E2E reales de Electron; instalación mediante instalador en otro equipo/VM limpia sigue pendiente. |

No se declara completo el cierre operativo de todo el tramo sólo por haber publicado el código.

## Validación del candidato

| Verificación | Resultado |
|---|---|
| Tipos, unitarias y compilación | **105 unitarias aprobadas**: 22 contratos, 67 API, 16 escritorio. |
| PostgreSQL/API | **69 casos hoja**, 73 entradas del ejecutor incluyendo cuatro contenedores; cero fallos/omisiones. |
| Electron real | **20/20**: incluidos rechazo/cancelación, cierre incierto y reinicio, fallos visibles y revisión de importes externos. |
| Reinicio/respaldo/restauración | **7/7 controles**, 20 tablas equivalentes por conteos/huellas; fixtures no vacías de las cinco tablas nuevas y limpieza de ambas bases propias. |
| Empaquetado Windows | Instalador NSIS y portable generados, SHA-256 verificado y origen de API registrado en manifiesto. |
| API Linux | Imagen `copiloto-api:2d6ce26` construida; label del commit correcto y usuario `node`. |

Las pruebas de proveedores usan `fetch` controlado y datos sintéticos. S20 utiliza un pedido externo sintético ya aceptado para comprobar el flujo de revisión/escritorio; no certifica recepción de una compra real. No se hicieron llamadas comerciales ni se habilitaron canales reales.

## Evidencias y artefactos

- [Resumen versionado](../evidencias/tramo1-boris.json).
- [Manifiesto del paquete Windows](../evidencias/tramo1-windows-manifest.json).
- [Captura sintética de revisión de pedido externo](../evidencias/tramo1-marketplace.png).
- [Reporte Electron completo local](../../tmp/system/22361ff1a34c49618d3a2d35f7358018/system-report.json).
- [Reporte de recuperación local](../../tmp/recovery/recovery_2026-11-02T20-09-08-828Z_62b2cf64-47e7-4c53-a241-87e0ad09c2d2.json).
- Instalador local: `release/0.1.0-cd573f27/Copiloto-Digital-0.1.0-x64-setup.exe`.
- Portable local: `release/0.1.0-cd573f27/Copiloto-Digital-0.1.0-x64-portable.exe`.

Los ejecutables se publican como artefactos preview, no como archivos de código Git. El manifiesto identifica commit, hashes, API y ausencia de certificación de instalación limpia. No se creó etiqueta estable `v0.1.0` ni se promueve automáticamente `main`.

## Uso del candidato y continuación

1. Instalar dependencias desde lockfile y aplicar `pnpm db:migrate` a la base de destino, con la cuenta administrativa adecuada. La migración agrega tablas y no reemplaza datos existentes.
2. Crear/configurar cuentas y catálogo definitivos; seguir [operación](../OPERACION_CIERRE.md) para permisos y servicios.
3. Configurar credenciales, entorno, local, HTTPS y mappings según [integraciones](../INTEGRACIONES_MARKETPLACES.md). Mantener proveedores deshabilitados hasta preparar el destino real.
4. Probar el instalador en otro Windows y después ejecutar la activación y el piloto del tramo 2 con cada proveedor.

El trabajo continúa sobre este candidato. Las esperas externas no impidieron desarrollar, probar ni publicar; siguen siendo necesarias para acreditar operación real.
