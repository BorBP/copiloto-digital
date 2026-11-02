# Copiloto Digital

Base de una aplicación de escritorio para organizar la atención al cliente y el trabajo de cocina de pequeños locales gastronómicos.

Repositorio privado: https://github.com/BorBP/copiloto-digital.

Plan del 2 de noviembre: [cierre v2 en dos tramos, a cargo de Boris](docs/PLAN_CIERRE_BORIS_DOS_TRAMOS.md), con **recepción automática oficial de Uber Eats y PedidosYa**, además de WhatsApp real. Su estimación inicial fue **82–126 h activas**; el [informe de revisión](docs/REVISION_SISTEMA_2026-11-02.md) conserva el diagnóstico anterior al desarrollo.

**Desarrollo posterior del tramo 1:** conectores y cierre técnico implementados; 105 unitarias, 69 casos de integración y 20 E2E aprobados, más instalador e imagen de API generados. La activación real y la instalación limpia siguen pendientes. Consultar [avance y evidencias vigentes](docs/AVANCE_TRAMO1_BORIS.md). La estimación y el estado anterior corresponden al inicio del plan; no son una nueva medición del trabajo restante.

## Estado del desarrollo

- Espacio de trabajo pnpm con Electron/React, API Fastify y contratos TypeScript/Zod.
- API de catálogo, pedidos, confirmación humana, estados, conversaciones y métricas.
- Usuarios por roles, sesiones con expiración, control de versiones y operaciones idempotentes.
- Migraciones PostgreSQL y catálogo ficticio para desarrollo.
- Escritorio conectado a la API: sesión, Atención, Cocina y Catálogo.
- Borradores editables, confirmación humana, disponibilidad, toma humana y pausa del asistente.
- Preparación para trabajo paralelo con `main`, `dev`, `test` y ramas por módulo.

El escritorio trabaja con los datos guardados por la API y requiere usuarios creados en el backend. Los conectores de WhatsApp, PedidosYa, Uber Eats y LLM necesitan configuración y pruebas con sus cuentas; seleccionar un canal al registrar un pedido no conecta al proveedor. Ver [conectores y límites](docs/INTEGRACIONES_MARKETPLACES.md) y [avance técnico vigente](docs/AVANCE_TRAMO1_BORIS.md).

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
# Crear un usuario local siguiendo docs/API_BORIS.md (sin contraseñas predeterminadas).
pnpm dev:api
```

En otra terminal de esta carpeta:

```powershell
pnpm dev:desktop
```

La API usa `http://127.0.0.1:3001/health`; `/ready` comprueba PostgreSQL, el conjunto de migraciones con sus checksums y la configuración inicial. El escritorio requiere la API, PostgreSQL migrado y un usuario creado con `pnpm user:create`. Su configuración y operación se explican en [Escritorio](apps/desktop/README.md).

Para utilizar el backend, consultar [el contrato de API y creación de usuarios](docs/API_BORIS.md). El acceso a datos requiere un token de sesión; la cocina solo recibe pedidos confirmados y su avance.

## Verificar

```powershell
pnpm typecheck
pnpm test
pnpm build
# Con base de prueba habilitada según docs/PRIMEROS_PASOS.md:
pnpm test:integration
```

`build` compila las fuentes. `pnpm package:windows`, ejecutado en Windows, genera instalador NSIS y portable con manifiesto SHA-256 en `release/`. El paquete del escritorio requiere backend configurado. Consultar [operación, despliegue y respaldo](docs/OPERACION_CIERRE.md).

Para recorrer la interfaz real de Electron en Windows, definir `TEST_DATABASE_URL` explícitamente con permisos para crear una base de ensayo y ejecutar `pnpm test:e2e`. El ensayo crea su propia base, usuarios, API y copia de escritorio, prueba el flujo completo y limpia únicamente sus recursos. Guarda reporte y capturas en `tmp/system/`, sin llamar a proveedores reales. Consultar [prueba integral](docs/PRUEBA_INTEGRAL.md).

Para respaldar el PostgreSQL configurado: `pnpm db:backup`. Para verificar reinicio, persistencia y restauración mediante dos bases temporales: definir `TEST_DATABASE_URL` del entorno de pruebas y ejecutar `pnpm verify:recovery`. Este segundo comando compila la API, crea y limpia únicamente sus bases de ensayo y genera evidencia en `tmp/recovery/`. Consultar [operación PostgreSQL](docs/POSTGRESQL_BORIS.md) y el [avance de Boris](docs/AVANCE_BORIS.md).

## Canales y asistente

El tramo 1 agrega la migración `005_marketplaces.sql` y conectores oficiales de Uber Eats/PedidosYa: inbox durable, mapping explícito de productos/modificadores, snapshot financiero original, confirmación humana y comandos comerciales con estados inciertos. [Configuración y límites de los conectores](docs/INTEGRACIONES_MARKETPLACES.md). Los servicios externos están desactivados por defecto; el desarrollo probado con fixtures no acredita activación de producción.

La rama de Sebastián agrega la migración `004_channels_assistant.sql`, entrada multicanal sin duplicados, borradores calculados por el backend, derivación humana y bandeja de salida. Por defecto utiliza reglas locales: no consume una API LLM ni envía mensajes reales. No es necesario sustituir tu `.env`; las variables nuevas tienen valores seguros por defecto y están descritas en `.env.example`.

Después de migrar la base de desarrollo, iniciar la API y configurar `COPILOTO_USERNAME` y `COPILOTO_PASSWORD` de un usuario de atención/admin en la terminal:

```powershell
pnpm simulate:channel tests/channels/whatsapp-message.json --dispatch-simulation
pnpm simulate:channel tests/channels/pedidosya-order.json
pnpm simulate:channel tests/channels/uber-eats-order.json
pnpm evaluate:assistant
```

Los ejemplos usan el catálogo ficticio de la semilla. `--dispatch-simulation` registra una salida simulada y nunca contacta al proveedor. El modo `manual` conserva una sugerencia que puede copiarse desde la conversación. El evaluador usa 30 mensajes sintéticos y reglas offline; no certifica un LLM real. WhatsApp real y OpenAI requieren configuración explícita, accesos, presupuesto y pruebas propias. Consultar [canales y LLM](docs/CANALES_LLM.md) y [avance de Sebastián](docs/AVANCE_SEBASTIAN.md).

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
