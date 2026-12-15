import assert from 'node:assert/strict';
import test from 'node:test';
import {
  age,
  canCloseOrder,
  kitchenStatuses,
  nextStatus,
  providerMoney,
} from '../src/presentation.ts';

test('kitchen excludes drafts and exposes only forward actions authorized for the role', () => {
  assert.deepEqual(kitchenStatuses, [
    'confirmado',
    'preparando',
    'listo',
    'en_reparto',
    'entregado',
  ]);
  assert.equal(nextStatus({ status: 'borrador' }, 'cocina'), null);
  assert.equal(nextStatus({ status: 'pendiente_revision' }, 'atencion'), null);
  assert.equal(nextStatus({ status: 'confirmado' }, 'cocina'), 'preparando');
  assert.equal(nextStatus({ status: 'preparando' }, 'cocina'), 'listo');
  assert.equal(nextStatus({ status: 'listo' }, 'cocina'), null);
  assert.equal(nextStatus({ status: 'listo' }, 'atencion'), 'entregado');
  assert.equal(nextStatus({ status: 'listo', deliveryMode: 'delivery' }, 'atencion'), 'en_reparto');
  assert.equal(
    nextStatus({ status: 'en_reparto', deliveryMode: 'delivery' }, 'atencion'),
    'entregado',
  );
  assert.equal(nextStatus({ status: 'en_reparto' }, 'cocina'), null);
});

test('only attention/admin can reject drafts or cancel active orders; terminal states cannot change', () => {
  for (const role of ['atencion', 'admin'] as const) {
    assert.equal(canCloseOrder({ status: 'borrador' }, role, 'rechazado'), true);
    assert.equal(canCloseOrder({ status: 'confirmado' }, role, 'rechazado'), false);
    for (const status of [
      'borrador',
      'pendiente_revision',
      'confirmado',
      'preparando',
      'listo',
      'en_reparto',
    ] as const)
      assert.equal(canCloseOrder({ status }, role, 'cancelado'), true);
    for (const status of ['entregado', 'rechazado', 'cancelado'] as const)
      assert.equal(canCloseOrder({ status }, role, 'cancelado'), false);
  }
  assert.equal(canCloseOrder({ status: 'preparando' }, 'cocina', 'cancelado'), false);
  assert.equal(canCloseOrder({ status: 'borrador' }, 'cocina', 'rechazado'), false);
});

test('provider currency respects its declared scale instead of treating minor units as CLP', () => {
  assert.equal(
    providerMoney(1250, 100, 'USD'),
    new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'USD' }).format(12.5),
  );
  assert.equal(
    providerMoney(9400, 1, 'CLP'),
    new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP' }).format(9400),
  );
  assert.equal(providerMoney(null, null, null), 'Importe pendiente de consulta');
  assert.equal(providerMoney(100, 0, 'CLP'), 'Importe pendiente de consulta');
});

test('order age stays readable beyond one hour and tolerates clock skew', () => {
  const now = Date.parse('2026-10-27T20:00:00Z');
  assert.equal(age('2026-10-27T18:35:00Z', now), '1 h 25 min');
  assert.equal(age('2026-10-27T20:01:00Z', now), '0 min');
});
