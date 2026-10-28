import assert from 'node:assert/strict';
import test from 'node:test';
import { age, kitchenStatuses, nextStatus } from '../src/presentation.ts';

test('kitchen excludes drafts and exposes only forward actions authorized for the role', () => {
  assert.deepEqual(kitchenStatuses, ['confirmado', 'preparando', 'listo', 'entregado']);
  assert.equal(nextStatus({ status: 'borrador' }, 'cocina'), null);
  assert.equal(nextStatus({ status: 'pendiente_revision' }, 'atencion'), null);
  assert.equal(nextStatus({ status: 'confirmado' }, 'cocina'), 'preparando');
  assert.equal(nextStatus({ status: 'preparando' }, 'cocina'), 'listo');
  assert.equal(nextStatus({ status: 'listo' }, 'cocina'), null);
  assert.equal(nextStatus({ status: 'listo' }, 'atencion'), 'entregado');
});

test('order age stays readable beyond one hour and tolerates clock skew', () => {
  const now = Date.parse('2026-10-27T20:00:00Z');
  assert.equal(age('2026-10-27T18:35:00Z', now), '1 h 25 min');
  assert.equal(age('2026-10-27T20:01:00Z', now), '0 min');
});
