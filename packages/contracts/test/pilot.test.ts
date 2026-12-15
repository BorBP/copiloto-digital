import test from 'node:test';
import assert from 'node:assert/strict';
import { pilotRunSchema } from '../src/pilot.ts';
const sample = {
  idempotencyKey: 'ee334bb7-bfa0-484e-8624-7d6c74ddbb1a',
  name: 'Ensayo sintético',
  context: 'synthetic',
  from: '2026-11-02T10:00:00Z',
  to: '2026-11-02T11:00:00Z',
  observed: {
    cases: 10,
    minutes: 20,
    queries: 5,
    autoResolvedQueries: 2,
    orders: 3,
    autoEnteredOrders: 1,
    casesWithErrors: 1,
  },
  baseline: null,
  comparable: false,
  easeScores: [],
  cost: null,
};
test('pilot rejects invented actor fields, impossible numerators and unsupported contexts', () => {
  assert.equal(pilotRunSchema.safeParse(sample).success, true);
  assert.equal(
    pilotRunSchema.safeParse({ ...sample, actorId: sample.idempotencyKey }).success,
    false,
  );
  assert.equal(
    pilotRunSchema.safeParse({ ...sample, context: 'verified-production' }).success,
    false,
  );
  for (const observed of [
    { ...sample.observed, autoResolvedQueries: 6 },
    { ...sample.observed, autoEnteredOrders: 4 },
    { ...sample.observed, casesWithErrors: 11 },
  ])
    assert.equal(pilotRunSchema.safeParse({ ...sample, observed }).success, false);
});
test('pilot comparisons require nonempty samples and declared comparable baseline', () => {
  assert.equal(pilotRunSchema.safeParse({ ...sample, comparable: true }).success, false);
  assert.equal(
    pilotRunSchema.safeParse({ ...sample, comparable: true, baseline: { cases: 0, minutes: 20 } })
      .success,
    false,
  );
  assert.equal(
    pilotRunSchema.safeParse({ ...sample, comparable: true, baseline: { cases: 10, minutes: 30 } })
      .success,
    true,
  );
  assert.equal(pilotRunSchema.safeParse({ ...sample, to: sample.from }).success, false);
  assert.equal(
    pilotRunSchema.safeParse({
      ...sample,
      cost: { currency: 'CLP', amount: 0, kind: 'observed', reference: 'Registro de prueba' },
    }).success,
    true,
  );
  assert.equal(pilotRunSchema.safeParse({ ...sample, easeScores: [0] }).success, false);
});
