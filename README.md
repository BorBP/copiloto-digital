# Copiloto Digital

Base de una aplicación de escritorio para organizar la atención al cliente y el trabajo de cocina de pequeños locales gastronómicos.

Repositorio privado: https://github.com/BorBP/copiloto-digital.

## Estado de la base

- Espacio de trabajo pnpm con Electron/React, API Fastify y contratos TypeScript/Zod.
- API de salud y disponibilidad de PostgreSQL; migraciones y catálogo ficticio.
- Pantallas iniciales con datos demostrativos: Atención, Cocina y Catálogo.
- Preparación para trabajo paralelo con `main`, `dev`, `test` y ramas por módulo.

La recepción de pedidos reales, autenticación completa y conexión de WhatsApp, PedidosYa, Uber Eats y LLM son tareas de desarrollo posteriores. Los datos de las pantallas iniciales son ejemplos locales.

## Iniciar

Requiere Node.js 24, pnpm 11.25.0 y Docker Desktop activo para PostgreSQL.

PostgreSQL se publica únicamente en `127.0.0.1:55432` para evitar conflictos con instalaciones existentes. Electron descarga su ejecutable al primer arranque; esa primera preparación requiere conexión a internet.

```powershell
pnpm install
Copy-Item .env.example .env
# Editar .env y sustituir la contraseña de ejemplo en ambas variables.
docker compose up -d postgres
pnpm db:migrate
# Para cargar productos ficticios: ALLOW_DEMO_SEED=true en .env, luego:
pnpm db:seed
pnpm dev:api
```

En otra terminal de esta carpeta:

```powershell
pnpm dev:desktop
```

La API usa `http://127.0.0.1:3001/health`; `/ready` solo indica disponibilidad si PostgreSQL responde. El escritorio inicial utiliza datos de demostración y no depende de que la API esté activa.

## Verificar

```powershell
pnpm typecheck
pnpm test
pnpm build
# Con base de prueba habilitada según docs/PRIMEROS_PASOS.md:
pnpm test:integration
```

`build` compila las fuentes; no genera todavía un instalador distribuible de Windows.

## Organización

```text
apps/api/             API y scripts de PostgreSQL
apps/desktop/         Cliente Electron + React
packages/contracts/   Contratos comunes
db/migrations/        Migraciones SQL
db/seeds/             Datos ficticios
tests/integration/    Pruebas con PostgreSQL
docs/                 Guías de instalación y equipo
.github/              CI, plantillas de issues y PR
```

## Trabajo del equipo

| Rama | Uso o responsable provisional |
|---|---|
| main | Base aprobada y entregas |
| dev | Integración del equipo |
| test | Candidato en validación |
| feature/db-orders | Boris: API y PostgreSQL |
| feature/desktop-kitchen | Fabián: escritorio y cocina |
| feature/channels-llm | Sebastián: canales y asistente |

Flujo: `feature/* → dev → test → main`. Cada integrante trabaja en un clon independiente. Consultar [guía de equipo](docs/EQUIPO_GITHUB.md), [primeros pasos](docs/PRIMEROS_PASOS.md) y [plan detallado](PLAN_TRABAJO_COPILOTO_DIGITAL.md).

Nunca subir `.env`, claves, conversaciones reales ni respaldos de clientes.
