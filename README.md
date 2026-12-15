# Copiloto Digital

Sistema de atención, toma de pedidos, tablero de cocina y trazabilidad operativa para locales gastronómicos. Incluye aplicación de escritorio para Windows (Electron y React), API REST en TypeScript (Fastify 5) y persistencia en PostgreSQL 18.

**[Probar la demo](https://copiloto-digital.vercel.app)**: entra con un clic como atención, cocina o administración. Envía el mismo pedido dos veces y comprueba que la cocina recibe uno. Los datos son ficticios y vuelven al inicio cuando nadie usa la demo por un rato.

![Tablero de cocina de Copiloto Digital con un pedido de prueba entregado](docs/evidencias/prueba-integral-entregado.png)

## Qué resuelve

Centraliza los pedidos manuales, las consultas entrantes con asistente por reglas o LLM y la recepción desde canales externos en un único flujo auditable con confirmación humana obligatoria antes de pasar a cocina:

- Los precios y totales se calculan siempre en el servidor, protegiendo las transiciones concurrentes mediante `FOR UPDATE`, `expectedVersion` y claves de idempotencia transaccionales en `api_operations`.
- El ciclo de cocina separa cada etapa (`borrador`, `pendiente_revision`, `confirmado`, `preparando`, `listo`, `en_reparto`, `entregado`) y restringe acciones por rol (`admin`, `atencion`, `cocina`).
- Los envíos a plataformas y canales usan un outbox en tres fases: reclamo en PostgreSQL, despacho HTTP fuera de transacciones y conciliación manual cuando una respuesta externa queda en estado incierto (`uncertain`).
- El módulo de indicadores separa registros operativos de simulaciones y calcula GMV entregado (`deliveredRevenueClp`), cancelaciones, cobertura de respuesta útil y medianas SLA (`orderSla`).

## Stack

- **Backend**: Node.js 24, TypeScript 5.9, Fastify 5, Zod 4 y `pg` sobre PostgreSQL 18.
- **Escritorio**: Electron 42 (`contextIsolation` y `sandbox` activos), React 19 y Vite 7.
- **Calidad y CI**: pnpm workspaces, ESLint con `typescript-eslint`, Prettier, `node --test`, PostgreSQL 18 en GitHub Actions, verificación de respaldo y restauración con `pg_dump`/`pg_restore` y escaneo Gitleaks.

## Arquitectura

```mermaid
flowchart LR
  Sim["Simulador WhatsApp / Clientes"] -->|POST /channels/simulate o webhooks| API["API Fastify 5 (TypeScript)"]
  Mkt["Uber Eats / PedidosYa (webhooks)"] -->|HMAC / JWT| API
  Desk["Escritorio Electron + React\n(Atención, Cocina, Catálogo, Métricas)"] -->|Bearer + idempotencyKey| API
  API -->|Transacciones, bloqueos y outbox 3 fases| PG[("PostgreSQL 18\nMigraciones 001 a 010")]
  API -->|Evaluación acotada| LLM["Asistente (reglas locales u OpenAI opcional)"]
```

El diseño transaccional del outbox y de la idempotencia está documentado en [ADR-001: Outbox en tres fases e idempotencia](docs/adr/001-outbox-y-idempotencia.md).

## Inicio rápido

Requiere **Node.js 24.x**, **pnpm 11.25.0** y **Docker Desktop** con soporte para PostgreSQL 18.

```powershell
node scripts/prepare-local.mjs
pnpm.cmd install --frozen-lockfile
docker compose up -d --wait postgres
pnpm.cmd db:migrate
pnpm.cmd check
```

Para crear usuarios de prueba, iniciar API y escritorio o generar el instalador en Windows, revisa la [guía de instalación](docs/INSTALACION.md). Si quieres probar el flujo conversacional completo sin conectar proveedores reales, sigue la [guía del simulador](docs/TESTEO_SIMULADOR.md) junto a [simulador-whatsapp-copiloto](https://github.com/BorBP/simulador-whatsapp-copiloto).

## Demo pública

[`vercel.json`](vercel.json) publica la interfaz de escritorio como página web junto a un contenedor ([`Dockerfile.demo`](Dockerfile.demo)) con la API. Las copias que enciende Vercel comparten una base PostgreSQL en Neon, exclusiva de la demo. Es solo para demostración: una instalación real usa `Dockerfile.api` y su propia base.

- El ingreso sin contraseña (`/demo/login`) se registra únicamente con `DEMO_MODE=true`; en otro caso responde 404.
- `ALLOWED_ORIGINS` define los orígenes web exactos que acepta la API. Sin esa variable solo acepta la aplicación de escritorio.
- WhatsApp, Uber Eats, PedidosYa y el LLM remoto permanecen desactivados. Los mensajes de clientes son simulados.
- La base vuelve a sus datos iniciales al iniciar el servidor si nadie entró en los últimos 20 minutos. Solo se reinicia una base vacía o marcada por la propia demo; cualquier otra se rechaza.
- Los visitantes simultáneos comparten los mismos pedidos: puedes abrir atención y cocina en dos pestañas.

## Tests y CI

```bash
pnpm format:check                               # Formato Prettier
pnpm lint                                       # ESLint + typescript-eslint
pnpm check                                      # Typecheck, unitarios (contracts, api, desktop) y build
node --test scripts/demo-config.test.mjs        # Validación de perfil aislado de demostración
pnpm security:dependencies                      # Regresión sobre resolución segura de minimatch
pnpm test:integration                           # Suite de integración en PostgreSQL 18 (usa TEST_DATABASE_URL)
pnpm --filter @copiloto/api evaluate:assistant  # Evaluación offline del asistente (30 casos)
pnpm --filter @copiloto/api verify:recovery     # Respaldo, restauración y hashes en PostgreSQL
```

El flujo [`.github/workflows/ci.yml`](.github/workflows/ci.yml) ejecuta todas estas comprobaciones contra un servicio PostgreSQL 18 en cada push y pull request hacia `main`.

## Equipo y aporte

| Integrante      | Responsabilidad principal                                                                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Boris Baier** | Esquema y migraciones PostgreSQL (`001` a `010`), índices y recuperación, API Fastify, idempotencia de pedidos, autenticación `scrypt` con sesiones hasheadas, permisos por rol, outbox en tres fases, conectores de plataformas, métricas SLA/GMV, endurecimiento UI/a11y, seguridad y CI. |
| **Fabián**      | Interfaz de escritorio Electron y React para Atención, Catálogo y tablero de Cocina.                                                                                                                                                                                                        |
| **Sebastián**   | Canales conversacionales, asistente por reglas/LLM, derivación humana y evaluación de corpus.                                                                                                                                                                                               |

## Uso de IA

Durante el desarrollo se usaron Codex y Claude como apoyo para redactar código inicial, refactorizaciones y pruebas. Todo el diseño de seguridad, las migraciones SQL, el control transaccional y las verificaciones en PostgreSQL 18 y GitHub Actions fueron revisados y validados por el autor.

## Límites conocidos

- Las integraciones con WhatsApp, Uber Eats, PedidosYa y LLM remoto vienen desactivadas por defecto; habilitarlas exige credenciales reales, servidor HTTPS público ([guía de operación](docs/OPERACION_CIERRE.md)) y [activación controlada](docs/ACTIVACION_CANALES.md).
- Las pruebas actuales verifican el comportamiento técnico con datos sintéticos; el ahorro de tiempo, costos y operación en local requieren un [piloto presencial](docs/PILOTO_Y_OPERACION.md).
- El instalador Windows NSIS/portable generado en CI no incluye firma digital de editor.

## Documentación de referencia

- [ADR-001: Outbox en tres fases e idempotencia](docs/adr/001-outbox-y-idempotencia.md)
- [Instalación paso a paso en Windows](docs/INSTALACION.md) · [Prueba con simulador](docs/TESTEO_SIMULADOR.md)
- [API y permisos](docs/API_BORIS.md) · [PostgreSQL y recuperación](docs/POSTGRESQL_BORIS.md) · [Seguridad del sistema](docs/SEGURIDAD_SISTEMA.md)
- [Archivo histórico de planes y avances](docs/historial/)

## Licencia

[MIT](LICENSE), a nombre del Equipo Copiloto Digital.
