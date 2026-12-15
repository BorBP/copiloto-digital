import assert from 'node:assert/strict';
import test from 'node:test';
import { csvCell, metricsCsv, metricsPath } from '../src/metrics-export.ts';
import type { Metrics } from '../src/types.ts';

test('metrics filters preserve explicit time bounds and data scope', () => {
  const url = new URL(
    metricsPath('2026-11-02T12:00:00Z', '2026-11-02T13:00:00Z', 'simulated'),
    'http://localhost',
  );
  assert.equal(url.searchParams.get('from'), '2026-11-02T12:00:00.000Z');
  assert.equal(url.searchParams.get('to'), '2026-11-02T13:00:00.000Z');
  assert.equal(url.searchParams.get('scope'), 'simulated');
  assert.equal(metricsPath('', ''), '/metrics?scope=operational');
  for (const [from, to] of [
    ['invalid', ''],
    ['2026-11-02T13:00:00Z', '2026-11-02T12:00:00Z'],
    ['2026-11-02T12:00:00Z', '2026-11-02T12:00:00Z'],
  ])
    assert.throws(() => metricsPath(from, to));
});

test('CSV leaves unmeasured values explicit and preserves denominator, scope and boundaries', () => {
  const metrics: Metrics = {
    ordersTotal: 0,
    ordersByStatus: [],
    messagesTotal: 2,
    conversationsAwaitingHuman: 0,
    usefulResponse: {
      samples: 0,
      medianSeconds: null,
      percentUnder60: null,
      inboundQueries: 2,
      unmeasuredQueries: 2,
      measurementCoveragePercent: 0,
      timingSource: 'local_message_receipt',
    },
    period: { from: null, to: '2026-11-02T13:00:00Z', endExclusive: true },
    scope: 'simulated',
    currentQueueScope: 'all_current_conversations',
    evaluationNote: '=not a formula',
  };
  const csv = metricsCsv(metrics);
  assert.ok(csv.startsWith('\ufeff'));
  assert.ok(csv.includes('"Mediana respuesta útil";"Sin medir"'));
  assert.ok(csv.includes('"Consultas sin medir";"2"'));
  assert.ok(csv.includes('"Cobertura de evaluación";"0"'));
  assert.ok(csv.includes('"simulated"'));
  assert.ok(csv.includes('"Límite exclusivo"'));
  assert.ok(csv.includes('"\'=not a formula"'));
});

test('CSV quotes separators/newlines/quotes and neutralizes spreadsheet formula text', () => {
  assert.equal(csvCell('uno;"dos"\r\ntres'), '"uno;""dos""\r\ntres"');
  for (const input of ['=2+2', '+SUM(A1)', '-10+5', '@SUM(A1)', ' \t=2+2'])
    assert.equal(csvCell(input), '"\'' + input + '"');
  assert.equal(csvCell(-10), '"-10"');
  assert.equal(csvCell(null), '"Sin medir"');
});
