# Copiloto Digital

Sistema de atención, toma de pedidos, cocina y trazabilidad operativa para locales gastronómicos, con escritorio Windows (Electron + React), API REST (Fastify + TypeScript) y PostgreSQL 18.

![Métricas operacionales y trazabilidad en Copiloto Digital](docs/evidencias/tramo2-metricas.png)

## Qué resuelve

Centraliza pedidos manuales, conversaciones con asistente por reglas/LLM y recepción estructurada de canales externos en un único flujo auditable con **confirmación humana obligatoria**:

- **Integridad de pedidos y concurrencia**: cálculo de totales y precios en servidor, bloqueo pesimista (`FOR UPDATE`), control de versión optimista y claves de idempotencia transaccionales en `api_operations`.
- **Flujo completo de cocina y delivery**: `borrador → pendiente_revision → confirmado → preparando → listo → en_reparto → entregado`, con aislamiento estricto de permisos por rol (`admin`, `atencion`, `cocina`).
- **Outbox desacoplado en 3 fases**: reclamo en PostgreSQL, despacho HTTP externo fuera de transacciones/locks y conciliación explícita ante respuestas inciertas (`uncertain`).
- **Analítica operacional**: separación entre alcance operativo y simulado, GMV entregado (`deliveredRevenueClp`), tasa de cancelación, cobertura de respuestas útiles y medianas SLA por etapa (`orderSla`).

## Stack

- **Backend**: Node.js 24, TypeScript 5.9, Fastify 5, Zod 4, `pg` (PostgreSQL 18).
- **Escritorio**: Electron 42 (context isolation + sandbox), React 19, Vite 7.
- **Calidad y CI**: pnpm workspaces, ESLint + `typescript-eslint`, Prettier, `node --test`, PostgreSQL 18 en GitHub Actions, verificación de respaldo/restauración (`pg_dump`/`pg_restore`) y escaneo Gitleaks.

## Arquitectura

```mermaid
flowchart LR
  Sim["Simulador WhatsApp / Clientes"] -->|POST /channels/simulate o webhooks| API["API Fastify 5 (TypeScript)"]
  Mkt["Uber Eats / PedidosYa (webhooks)"] -->|HMAC / JWT| API
  Desk["Escritorio Electron + React\n(Atención · Cocina · Catálogo · Métricas)"] -->|Bearer + Idempotency-Key| API
  API -->|Transacciones, bloqueos y outbox 3 fases| PG[("PostgreSQL 18\nMigraciones 001–010")]
  API -->|Evaluación acotada| LLM["Asistente (reglas locales / OpenAI opcional)"]
```

## Inicio rápido

1. Requisitos: **Node.js 24.x**, **pnpm 11.25.0** y **Docker Desktop** (PostgreSQL 18).
2. Preparar entorno local, migrar esquema y levantar el sistema:

```powershell
node scripts/prepare-local.mjs
pnpm.cmd install --frozen-lockfile
docker compose up -d --wait postgres
pnpm.cmd db:migrate
pnpm.cmd check
```

Consulta la [guía completa de instalación en Windows](docs/INSTALACION.md) para crear cuentas de prueba, iniciar API/escritorio o generar el instalador, y la [guía de demostración con el simulador](docs/TESTEO_SIMULADOR.md) para probar el flujo conversacional completo junto a [simulador-whatsapp-copiloto](https://github.com/BorBP/simulador-whatsapp-copiloto).

## Tests y CI

```bash
pnpm format:check                          # Formato Prettier unificado
pnpm lint                                  # ESLint + typescript-eslint
pnpm check                                 # Typecheck + unitarios (contracts, api, desktop) + build
pnpm test:integration                      # Integración real contra PostgreSQL 18 (requiere TEST_DATABASE_URL)
pnpm --filter @copiloto/api evaluate:assistant  # Corpus offline del asistente (30 casos)
pnpm --filter @copiloto/api verify:recovery     # Respaldo, restauración y hashes en PostgreSQL
```

El workflow de CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) ejecuta formato, lint, typecheck, pruebas unitarias, seguridad de dependencias, migraciones, semilla, suite de integración en PostgreSQL 18, compilación, evaluación offline del asistente y verificación completa de recuperación.

## Equipo y aporte

| Integrante      | Responsabilidad principal                                                                                                                                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Boris Baier** | Arquitectura PostgreSQL (`001`–`010`, índices, bloqueos, respaldo/recuperación), API Fastify, idempotencia de pedidos, autenticación `scrypt` + sesiones hasheadas, roles, outbox en 3 fases, conectores marketplaces, métricas SLA/GMV, seguridad y CI. |
| **Fabián**      | Interfaz de escritorio Electron + React para Atención, Catálogo y tablero de Cocina.                                                                                                                                                                     |
| **Sebastián**   | Canales conversacionales, asistente por reglas/LLM, derivación humana y evaluación de corpus.                                                                                                                                                            |

## Uso de IA

El desarrollo contó con asistencia de **Codex** y **Claude** para acelerar implementaciones, refactorizaciones y generación de pruebas; todo el código, los contratos de seguridad, las migraciones SQL, el manejo de transacciones/concurrencia y las verificaciones en PostgreSQL 18 y CI fueron revisados, corregidos y validados por el autor.

## Límites conocidos

- **Integraciones externas desactivadas por defecto**: WhatsApp, Uber Eats, PedidosYa y LLM remoto requieren credenciales reales, servidor HTTPS público ([guía de operación](docs/OPERACION_CIERRE.md)) y [activación controlada](docs/ACTIVACION_CANALES.md).
- **Piloto presencial pendiente**: los ensayos actuales acreditan el comportamiento técnico con datos sintéticos; ahorro, costos y operación en local requieren [piloto real](docs/PILOTO_Y_OPERACION.md).
- **Empaquetado Windows**: el instalador NSIS/portable no cuenta con firma de editor.

## Documentación de referencia

- [Instalación paso a paso en Windows](docs/INSTALACION.md) · [Prueba con simulador](docs/TESTEO_SIMULADOR.md)
- [API y permisos](docs/API_BORIS.md) · [PostgreSQL y recuperación](docs/POSTGRESQL_BORIS.md) · [Seguridad del sistema](docs/SEGURIDAD_SISTEMA.md)
- [Archivo histórico de planes y avances](docs/historial/)
