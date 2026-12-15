import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pilotRunSchema } from '@copiloto/contracts';
import { prepareOutputDirectory, workspaceRoot, loadRootEnvironment } from './postgres-tools.mjs';

const [operation, ...args] = process.argv.slice(2);
const options = {};
for (let i = 0; i < args.length; i += 2) {
  if (
    !['--file', '--id', '--output', '--format', '--context'].includes(args[i]) ||
    !args[i + 1] ||
    options[args[i]] !== undefined
  )
    throw new Error('Uso: pilot-report.mjs template|record|list|export [opciones].');
  options[args[i]] = args[i + 1];
}
const safeOutput = async (name, value) => {
  const absolute = path.resolve(workspaceRoot, name);
  const folder = await prepareOutputDirectory(path.relative(workspaceRoot, path.dirname(absolute)));
  if (!['.json', '.csv'].includes(path.extname(absolute)))
    throw new Error('El reporte requiere extensión .json o .csv.');
  await writeFile(path.join(folder, path.basename(absolute)), value, { flag: 'wx', mode: 0o600 });
  console.log('Reporte guardado: ' + path.relative(workspaceRoot, absolute));
};
const csvCell = (value) => {
  let text = value === null || value === undefined ? 'Sin medir' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
};
let token, base;
async function request(route, method = 'GET', body) {
  const response = await fetch(new URL(route, base), {
    method,
    signal: AbortSignal.timeout(20000),
    redirect: 'error',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error('Operación rechazada: HTTP ' + response.status + '.');
  return data;
}
try {
  if (operation === 'template') {
    const context = options['--context'] ?? 'synthetic';
    if (!['synthetic', 'restaurant'].includes(context))
      throw new Error('El contexto debe ser synthetic o restaurant.');
    const now = Date.now();
    const data = {
      idempotencyKey: randomUUID(),
      name: 'Muestra por completar',
      context,
      from: new Date(now - 3600000).toISOString(),
      to: new Date(now).toISOString(),
      observed: {
        cases: 0,
        minutes: 0,
        queries: 0,
        autoResolvedQueries: 0,
        orders: 0,
        autoEnteredOrders: 0,
        casesWithErrors: 0,
      },
      baseline: null,
      comparable: false,
      easeScores: [],
      cost: null,
      notes:
        'Plantilla: completar con observaciones antes de registrar. No contiene resultados de piloto.',
    };
    await safeOutput(
      options['--output'] ?? 'tmp/pilot/template-' + data.idempotencyKey + '.json',
      JSON.stringify(data, null, 2) + '\n',
    );
  } else {
    if (!['record', 'list', 'export'].includes(operation))
      throw new Error('Uso: pilot-report.mjs template|record|list|export [opciones].');
    let input;
    if (operation === 'record') {
      if (!options['--file']) throw new Error('Define --file con la muestra observada.');
      const raw = await readFile(path.resolve(workspaceRoot, options['--file']), 'utf8');
      if (Buffer.byteLength(raw) > 64000) throw new Error('La muestra supera el tamaño permitido.');
      const parsed = pilotRunSchema.safeParse(JSON.parse(raw));
      if (!parsed.success)
        throw new Error(
          'La muestra no cumple el contrato: revisa período, campos, numeradores y comparabilidad.',
        );
      input = parsed.data;
    }
    if (operation === 'export' && !/^[a-f0-9-]{36}$/i.test(options['--id'] ?? ''))
      throw new Error('Define --id con el UUID del piloto.');
    loadRootEnvironment();
    base = new URL(process.env.COPILOTO_API_URL ?? 'http://127.0.0.1:3001');
    if (
      !(
        base.protocol === 'https:' ||
        (base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))
      ) ||
      base.username ||
      base.password ||
      base.pathname !== '/' ||
      base.search ||
      base.hash
    )
      throw new Error('Usa un origen HTTPS o HTTP local sin credenciales.');
    if (!process.env.COPILOTO_USERNAME || !process.env.COPILOTO_PASSWORD)
      throw new Error('Define COPILOTO_USERNAME y COPILOTO_PASSWORD en el entorno privado.');
    token = (
      await request('/auth/login', 'POST', {
        username: process.env.COPILOTO_USERNAME,
        password: process.env.COPILOTO_PASSWORD,
      })
    ).token;
    if (operation === 'record') {
      const result = await request('/pilot-runs', 'POST', input);
      console.log(
        JSON.stringify(
          {
            id: result.id,
            name: result.name,
            context: result.context,
            indicators: result.indicators,
          },
          null,
          2,
        ),
      );
    } else if (operation === 'list') {
      const rows = await request('/pilot-runs?limit=100');
      console.log(
        JSON.stringify(
          rows.map(({ id, name, context, period }) => ({ id, name, context, period })),
          null,
          2,
        ),
      );
    } else {
      const result = await request('/pilot-runs/' + options['--id']);
      const format = options['--format'] ?? 'json';
      if (!['json', 'csv'].includes(format)) throw new Error('El formato debe ser json o csv.');
      const indicators = result.indicators;
      const rows = [
        ['indicador', 'valor', 'numerador', 'denominador'],
        ['contexto', result.context],
        ['alcance_snapshot', result.metricsSnapshot.scope],
        ['periodo_desde', result.period.from],
        ['periodo_hasta_exclusivo', result.period.to],
        ['respuesta_util_mediana_segundos', result.metricsSnapshot.usefulResponse.medianSeconds],
        [
          'respuesta_util_menor_60_segundos_porcentaje',
          result.metricsSnapshot.usefulResponse.percentUnder60,
        ],
        [
          'respuesta_util_cobertura_porcentaje',
          result.metricsSnapshot.usefulResponse.measurementCoveragePercent,
          result.metricsSnapshot.usefulResponse.samples,
          result.metricsSnapshot.usefulResponse.inboundQueries,
        ],
        [
          'consultas_sin_respuesta_util_medida',
          result.metricsSnapshot.usefulResponse.unmeasuredQueries,
        ],
        [
          'consultas_resueltas_automaticamente_porcentaje',
          indicators.autoResolvedQueries.percent,
          indicators.autoResolvedQueries.numerator,
          indicators.autoResolvedQueries.denominator,
        ],
        [
          'pedidos_ingresados_automaticamente_porcentaje',
          indicators.autoEnteredOrders.percent,
          indicators.autoEnteredOrders.numerator,
          indicators.autoEnteredOrders.denominator,
        ],
        [
          'casos_con_error_porcentaje',
          indicators.casesWithErrors.percent,
          indicators.casesWithErrors.numerator,
          indicators.casesWithErrors.denominator,
        ],
        ['minutos_ahorrados_por_caso', indicators.time.savedMinutesPerCase],
        ['facilidad_media_1_a_5', indicators.ease.mean, '', indicators.ease.responses],
        ['costo_clp', indicators.cost?.amount ?? null],
        ['tipo_costo', indicators.cost?.kind ?? 'sin_medir'],
        ['fuente', indicators.reportingSource],
        ['verificacion_independiente', indicators.independentlyVerified],
        ['muestra_comparable', indicators.time.comparable],
        ['criterio_de_comparabilidad', result.observation.notes],
      ];
      const output =
        format === 'json'
          ? JSON.stringify(result, null, 2) + '\n'
          : rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
      await safeOutput(options['--output'] ?? 'tmp/pilot/' + result.id + '.' + format, output);
    }
  }
} catch (error) {
  const message =
    error instanceof Error &&
    /^(Uso:|Define |La muestra |El contexto |El formato |Usa |Operación rechazada:|El reporte )/.test(
      error.message,
    )
      ? error.message
      : 'No se pudo completar la operación de piloto. No se publicaron credenciales.';
  console.error(message);
  process.exitCode = 1;
} finally {
  if (token) {
    try {
      await request('/auth/logout', 'POST', {});
    } catch {
      /* Ignora fallos al cerrar sesión durante limpieza. */
    }
  }
}
