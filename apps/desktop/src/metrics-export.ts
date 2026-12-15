import type { Metrics } from './types';

export function metricsPath(
  from: string,
  to: string,
  scope: 'operational' | 'simulated' | 'all' = 'operational',
): string {
  const query = new URLSearchParams();
  if (!['operational', 'simulated', 'all'].includes(scope))
    throw new Error('El alcance de métricas no es válido.');
  query.set('scope', scope);
  const start = from ? new Date(from) : null;
  const end = to ? new Date(to) : null;
  if (
    (start && !Number.isFinite(start.getTime())) ||
    (end && !Number.isFinite(end.getTime())) ||
    (start && end && start.getTime() >= end.getTime())
  )
    throw new Error('Indica fechas válidas y un inicio anterior al fin.');
  if (start) query.set('from', start.toISOString());
  if (end) query.set('to', end.toISOString());
  return '/metrics' + (query.size ? '?' + query.toString() : '');
}

export function csvCell(value: string | number | null): string {
  if (value === null) return '"Sin medir"';
  // Spreadsheet formulas stay inert even when a label/note begins with spaces.
  const text =
    typeof value === 'string' && /^[\s]*[=+\-@]/.test(value) ? "'" + value : String(value);
  return '"' + text.replaceAll('"', '""') + '"';
}

export function metricsCsv(metrics: Metrics): string {
  const response = metrics.usefulResponse;
  const rows: (string | number | null)[][] = [
    ['Indicador', 'Valor', 'Unidad', 'Alcance'],
    [
      'Alcance de datos',
      metrics.scope ?? 'No informado por esta versión',
      'selección',
      'Operación / simulación / todos',
    ],
    ['Inicio', metrics.period.from ?? 'Sin límite inferior', 'ISO 8601', 'Período consultado'],
    [
      'Fin',
      metrics.period.to ?? 'Sin límite superior',
      'ISO 8601',
      metrics.period.endExclusive ? 'Límite exclusivo' : 'Período consultado',
    ],
    ['Pedidos', metrics.ordersTotal, 'pedidos', 'Creados en el período'],
    ...metrics.ordersByStatus.map((row) => [
      'Pedidos: ' + row.status,
      row.count,
      'pedidos',
      'Creados en el período',
    ]),
    ['Mensajes', metrics.messagesTotal, 'mensajes', 'Registrados en el período'],
    ['Consultas entrantes', response.inboundQueries, 'consultas', 'Recibidas en el período'],
    ['Respuestas útiles evaluadas', response.samples, 'consultas', 'Evaluación del personal'],
    ['Consultas sin medir', response.unmeasuredQueries, 'consultas', 'Recibidas en el período'],
    [
      'Cobertura de evaluación',
      response.measurementCoveragePercent,
      '%',
      'Consultas evaluadas / entrantes',
    ],
    ['Mediana respuesta útil', response.medianSeconds, 'segundos', 'Sólo consultas evaluadas'],
    [
      'Respuestas útiles menores a 60 s',
      response.percentUnder60,
      '%',
      'Sólo consultas evaluadas; menor estricto',
    ],
    [
      'Conversaciones en modo humano ahora',
      metrics.conversationsAwaitingHuman,
      'conversaciones',
      metrics.currentQueueScope,
    ],
    ['Fuente temporal', response.timingSource, 'registro local', 'No certifica entrega externa'],
    ['Nota de evaluación', metrics.evaluationNote, 'nota', 'Sin resultados de negocio inferidos'],
  ];
  if (metrics.marketplaces) {
    const market = metrics.marketplaces;
    rows.push(
      ['Registros marketplace', market.recordsTotal, 'registros', 'Período y alcance aplicados'],
      [
        'Pedidos ingresados automáticamente',
        market.ordersAutoEntered,
        'pedidos',
        'Ingreso, no aceptación ni entrega',
      ],
      [
        'Marketplaces en revisión',
        market.reviewRecords,
        'registros',
        'Período y alcance aplicados',
      ],
      [
        'Marketplaces cancelados',
        market.cancelledRecords,
        'registros',
        'Período y alcance aplicados',
      ],
      ['Marketplaces de producción', market.productionRecords, 'registros', 'Entorno declarado'],
      ['Marketplaces de sandbox', market.sandboxRecords, 'registros', 'Entorno declarado'],
      ['Nota marketplace', market.note, 'nota', 'Metodología'],
    );
  }
  if (metrics.assistant) {
    const assistant = metrics.assistant;
    rows.push(
      [
        'Eventos recibidos por asistente',
        assistant.receivedEvents,
        'eventos',
        'Período y alcance aplicados',
      ],
      [
        'Respuestas preparadas',
        assistant.preparedResponses,
        'respuestas',
        'No equivale a resolución',
      ],
      [
        'Eventos derivados a humano',
        assistant.humanRequiredEvents,
        'eventos',
        'Período y alcance aplicados',
      ],
      ['Eventos fallidos', assistant.failedEvents, 'eventos', 'Período y alcance aplicados'],
      ['Respuestas simuladas', assistant.simulatedResponses, 'respuestas', 'Sin envío real'],
      [
        'Respuestas aceptadas por proveedor',
        assistant.providerAcceptedResponses,
        'respuestas',
        'Aceptación del adaptador, no entrega',
      ],
      [
        'Respuestas con estado entregado',
        assistant.providerDeliveredResponses,
        'respuestas',
        'Callback registrado',
      ],
      [
        'Respuestas con estado leído',
        assistant.providerReadResponses,
        'respuestas',
        'Callback registrado',
      ],
      ['Nota asistente', assistant.note, 'nota', 'Metodología'],
    );
  }
  return '\ufeff' + rows.map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
