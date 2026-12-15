import test from 'node:test';
import assert from 'node:assert/strict';
import { pilotIndicators } from '../src/pilot.js';
import type { PilotRun } from '@copiloto/contracts';
const empty: PilotRun = {
  idempotencyKey: 'ee334bb7-bfa0-484e-8624-7d6c74ddbb1a',
  name: 'Vacío',
  context: 'synthetic',
  from: '2026-11-02T10:00:00Z',
  to: '2026-11-02T11:00:00Z',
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
  notes: '',
};
test('unobserved pilot metrics remain null instead of claiming success or free operation', () => {
  const output = pilotIndicators(empty);
  assert.equal(output.autoEnteredOrders.percent, null);
  assert.equal(output.autoResolvedQueries.percent, null);
  assert.equal(output.time.savedMinutesPerCase, null);
  assert.equal(output.ease.mean, null);
  assert.equal(output.cost, null);
  assert.equal(output.independentlyVerified, false);
});
test('pilot time comparison normalizes different batch sizes and retains a negative saving', () => {
  const output = pilotIndicators({
    ...empty,
    comparable: true,
    baseline: { cases: 10, minutes: 30 },
    observed: { ...empty.observed, cases: 5, minutes: 20 },
    easeScores: [1, 5],
  });
  assert.equal(output.time.baselineMinutesPerCase, 3);
  assert.equal(output.time.systemMinutesPerCase, 4);
  assert.equal(output.time.savedMinutesPerCase, -1);
  assert.ok(output.time.savedPercent! < 0);
  assert.equal(output.ease.mean, 3);
  assert.equal(output.ease.responses, 2);
});
