import assert from 'node:assert/strict';
import test from 'node:test';
import { metricsQuerySchema, orderDraftSchema, usefulResponseSchema } from '../src/index.js';

const id = 'fca9bb37-4bb4-4d7a-9c16-ffb34c49c302';

test('UUID identities are canonicalized before pricing, linkage and retry comparison', () => {
  const upper = id.toUpperCase();
  assert.equal(usefulResponseSchema.parse({ responseMessageId: upper }).responseMessageId, id);
  const draft = orderDraftSchema.parse({
    channel: 'manual',
    conversationId: upper,
    idempotencyKey: upper,
    deliveryMode: 'retiro',
    items: [{ productId: upper, quantity: 1 }],
  });
  assert.equal(draft.conversationId, id);
  assert.equal(draft.idempotencyKey, id);
  assert.equal(draft.items[0]!.productId, id);
});

test('useful-response input accepts only a response identity, never actor or timestamp overrides', () => {
  assert.deepEqual(usefulResponseSchema.parse({ responseMessageId: id }), {
    responseMessageId: id,
  });
  assert.equal(
    usefulResponseSchema.safeParse({ responseMessageId: 'arbitrary-event-id' }).success,
    false,
  );
  assert.equal(
    usefulResponseSchema.safeParse({ responseMessageId: id, markedBy: id }).success,
    false,
  );
  assert.equal(
    usefulResponseSchema.safeParse({
      responseMessageId: id,
      firstUsefulResponseAt: '2021-01-01T00:00:00Z',
    }).success,
    false,
  );
});

test('metrics windows require ISO datetimes with timezone and a strictly increasing interval', () => {
  assert.deepEqual(metricsQuerySchema.parse({}), {});
  assert.equal(
    metricsQuerySchema.safeParse({ from: '2021-01-01T00:00:00Z', to: '2021-01-02T00:00:00-03:00' })
      .success,
    true,
  );
  for (const query of [
    { from: '2021-01-01' },
    { from: '2021-01-01T00:00:00' },
    { from: '2021-01-02T00:00:00Z', to: '2021-01-01T00:00:00Z' },
    { from: '2021-01-01T00:00:00Z', to: '2021-01-01T00:00:00Z' },
    { timezone: 'America/Santiago' },
  ])
    assert.equal(metricsQuerySchema.safeParse(query).success, false);
});

test('conversation origin is optional for legacy drafts and must be a UUID when supplied', () => {
  const legacy = {
    channel: 'manual',
    idempotencyKey: id,
    deliveryMode: 'retiro',
    items: [{ productId: id, quantity: 1 }],
  };
  assert.equal(orderDraftSchema.safeParse(legacy).success, true);
  assert.equal(orderDraftSchema.safeParse({ ...legacy, conversationId: id }).success, true);
  assert.equal(
    orderDraftSchema.safeParse({ ...legacy, conversationId: 'external-customer' }).success,
    false,
  );
});
