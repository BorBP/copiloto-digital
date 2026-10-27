import assert from 'node:assert/strict';
import test from 'node:test';
import { orderDraftSchema } from '../src/index.js';

const draft = {
  channel: 'whatsapp',
  idempotencyKey: '61a5e40f-ddf8-40e8-9c18-1687a3c5d390',
  deliveryMode: 'retiro',
  items: [{ productId: 'ba69144f-d94a-4dab-ae50-c5eaebfc5d88', quantity: 2 }],
};

test('accepts a draft and supplies empty notes', () => {
  const parsed = orderDraftSchema.parse(draft);
  assert.equal(parsed.items[0]?.notes, '');
});

test('rejects caller-supplied totals and confirmation', () => {
  assert.equal(orderDraftSchema.safeParse({ ...draft, totalClp: 1, status: 'confirmado' }).success, false);
});

test('requires an address for delivery', () => {
  assert.equal(orderDraftSchema.safeParse({ ...draft, deliveryMode: 'delivery' }).success, false);
});

test('rejects negative quantities and empty carts', () => {
  assert.equal(orderDraftSchema.safeParse({ ...draft, items: [] }).success, false);
  assert.equal(orderDraftSchema.safeParse({ ...draft, items: [{ ...draft.items[0], quantity: -1 }] }).success, false);
});
