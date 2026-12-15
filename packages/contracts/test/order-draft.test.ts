import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assistantSettingsSchema,
  availabilityUpdateSchema,
  confirmOrderSchema,
  conversationCreateSchema,
  loginSchema,
  messageCreateSchema,
  orderDraftSchema,
  orderDraftUpdateSchema,
  orderTransitionSchema,
  productCreateSchema,
  productUpdateSchema,
  roleSchema,
} from '../src/index.js';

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
  assert.equal(
    orderDraftSchema.safeParse({ ...draft, totalClp: 1, status: 'confirmado' }).success,
    false,
  );
});

test('requires an address for delivery', () => {
  assert.equal(orderDraftSchema.safeParse({ ...draft, deliveryMode: 'delivery' }).success, false);
});

test('rejects negative quantities and empty carts', () => {
  assert.equal(orderDraftSchema.safeParse({ ...draft, items: [] }).success, false);
  assert.equal(
    orderDraftSchema.safeParse({ ...draft, items: [{ ...draft.items[0], quantity: -1 }] }).success,
    false,
  );
});

test('normalizes login usernames without modifying passwords', () => {
  const parsed = loginSchema.parse({ username: ' Boris.Admin ', password: ' clave con espacios ' });
  assert.equal(parsed.username, 'boris.admin');
  assert.equal(parsed.password, ' clave con espacios ');
  assert.equal(
    loginSchema.safeParse({ username: 'admin<script>', password: 'clave' }).success,
    false,
  );
  assert.equal(loginSchema.safeParse({ username: 'admin', password: '' }).success, false);
  assert.equal(
    loginSchema.safeParse({ username: 'admin', password: 'clave', role: 'admin' }).success,
    false,
  );
});

test('permits only the three staff roles', () => {
  for (const role of ['admin', 'atencion', 'cocina'])
    assert.equal(roleSchema.safeParse(role).success, true);
  assert.equal(roleSchema.safeParse('superadmin').success, false);
});

test('accepts integer CLP prices and rejects caller-supplied product versions', () => {
  const product = { sku: 'ROLL-01', name: ' Handroll ', priceClp: 3500 };
  assert.equal(productCreateSchema.parse(product).available, true);
  assert.equal(productCreateSchema.parse(product).name, 'Handroll');
  assert.equal(productCreateSchema.safeParse({ ...product, priceClp: -1 }).success, false);
  assert.equal(productCreateSchema.safeParse({ ...product, priceClp: 3.5 }).success, false);
  assert.equal(productCreateSchema.safeParse({ ...product, version: 100 }).success, false);
});

test('requires boolean availability and a positive integer version', () => {
  assert.deepEqual(availabilityUpdateSchema.parse({ available: false, expectedVersion: 1 }), {
    available: false,
    expectedVersion: 1,
  });
  for (const expectedVersion of [0, -1, 1.5]) {
    assert.equal(
      availabilityUpdateSchema.safeParse({ available: true, expectedVersion }).success,
      false,
    );
  }
  assert.equal(
    availabilityUpdateSchema.safeParse({ available: 'false', expectedVersion: 1 }).success,
    false,
  );
});

test('catalog edits bound database integers and cannot rewrite identity or availability', () => {
  assert.equal(
    productCreateSchema.safeParse({ sku: 'A', name: 'Producto', priceClp: 2147483648 }).success,
    false,
  );
  assert.equal(productUpdateSchema.safeParse({ expectedVersion: 1, priceClp: 0 }).success, true);
  assert.equal(productUpdateSchema.safeParse({ expectedVersion: 1 }).success, false);
  assert.equal(
    productUpdateSchema.safeParse({ expectedVersion: 1, name: 'Nuevo', available: false }).success,
    false,
  );
});

test('draft updates require an address and cannot change channel or creation identity', () => {
  const update = { expectedVersion: 2, deliveryMode: 'retiro', items: draft.items };
  assert.equal(orderDraftUpdateSchema.safeParse(update).success, true);
  assert.equal(
    orderDraftUpdateSchema.safeParse({ ...update, deliveryMode: 'delivery' }).success,
    false,
  );
  assert.equal(
    orderDraftUpdateSchema.safeParse({
      ...update,
      deliveryMode: 'delivery',
      deliveryAddress: ' Calle 123 ',
    }).success,
    true,
  );
  for (const identity of [
    { channel: 'manual' },
    { externalOrderId: 'otro-pedido' },
    { idempotencyKey: draft.idempotencyKey },
  ]) {
    assert.equal(orderDraftUpdateSchema.safeParse({ ...update, ...identity }).success, false);
  }
});

test('confirmation requires an operation key and bounds the worker estimate', () => {
  const confirmation = { expectedVersion: 2, idempotencyKey: draft.idempotencyKey };
  assert.equal(confirmOrderSchema.safeParse(confirmation).success, true);
  for (const estimatedMinutes of [null, 0, 1440]) {
    assert.equal(confirmOrderSchema.safeParse({ ...confirmation, estimatedMinutes }).success, true);
  }
  for (const estimatedMinutes of [-1, 1441, 1.2]) {
    assert.equal(
      confirmOrderSchema.safeParse({ ...confirmation, estimatedMinutes }).success,
      false,
    );
  }
  assert.equal(confirmOrderSchema.safeParse({ expectedVersion: 2 }).success, false);
  assert.equal(
    confirmOrderSchema.safeParse({ ...confirmation, idempotencyKey: 'doble-click' }).success,
    false,
  );
});

test('generic status changes cannot bypass the confirmation endpoint', () => {
  const operation = { expectedVersion: 2, idempotencyKey: draft.idempotencyKey };
  assert.equal(
    orderTransitionSchema.safeParse({ ...operation, status: 'preparando' }).success,
    true,
  );
  assert.equal(
    orderTransitionSchema.safeParse({ ...operation, status: 'confirmado' }).success,
    false,
  );
  assert.equal(
    orderTransitionSchema.parse({ ...operation, status: 'cancelado', reason: ' Cliente cancela ' })
      .reason,
    'Cliente cancela',
  );
  assert.equal(
    orderTransitionSchema.safeParse({ ...operation, status: 'listo', reason: 'x'.repeat(501) })
      .success,
    false,
  );
});

test('conversations require a channel and stable external customer identity', () => {
  assert.equal(
    conversationCreateSchema.parse({ channel: 'whatsapp', externalCustomerId: ' cliente-123 ' })
      .externalCustomerId,
    'cliente-123',
  );
  assert.equal(
    conversationCreateSchema.safeParse({ channel: 'whatsapp', externalCustomerId: ' ' }).success,
    false,
  );
  assert.equal(
    conversationCreateSchema.safeParse({ channel: 'instagram', externalCustomerId: '123' }).success,
    false,
  );
});

test('messages preserve event identity and reject empty or oversized text', () => {
  const message = { externalMessageId: 'evento-1', body: ' Hola ' };
  assert.deepEqual(messageCreateSchema.parse(message), {
    externalMessageId: 'evento-1',
    body: 'Hola',
    direction: 'inbound',
  });
  assert.equal(messageCreateSchema.safeParse({ ...message, body: '  ' }).success, false);
  assert.equal(
    messageCreateSchema.safeParse({ ...message, body: 'x'.repeat(10001) }).success,
    false,
  );
  assert.equal(messageCreateSchema.safeParse({ ...message, direction: 'system' }).success, false);
});

test('assistant pause uses optimistic locking and bounded optional estimates', () => {
  assert.equal(
    assistantSettingsSchema.safeParse({ assistantPaused: true, expectedVersion: 1 }).success,
    true,
  );
  assert.equal(
    assistantSettingsSchema.safeParse({
      assistantPaused: false,
      expectedVersion: 2,
      estimatedMinutes: 30,
    }).success,
    true,
  );
  assert.equal(
    assistantSettingsSchema.safeParse({
      assistantPaused: false,
      expectedVersion: 3,
      estimatedMinutes: null,
    }).success,
    true,
  );
  assert.equal(assistantSettingsSchema.safeParse({ assistantPaused: false }).success, false);
  assert.equal(
    assistantSettingsSchema.safeParse({
      assistantPaused: true,
      expectedVersion: 1,
      estimatedMinutes: 1441,
    }).success,
    false,
  );
});
