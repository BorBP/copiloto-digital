import test from 'node:test';
import assert from 'node:assert/strict';
import type { Product, AssistantOutput } from '@copiloto/contracts';
import { createRulesProvider, validateAssistantOutput } from '../src/channels/assistant.js';
const catalog: Product[] = [
  'Handroll vegetariano',
  'Handroll de pollo',
  'Completo italiano',
  'Bebida 350 ml',
  'Papas fritas',
  'Sándwich de pollo',
].map((name, i) => ({
  id: `20000000-0000-4000-8000-00000000000${i + 1}`,
  name,
  sku: 'T-' + i,
  priceClp: [3300, 3500, 2800, 1200, 2500, 3900][i],
  available: true,
  version: 1,
  updatedAt: new Date().toISOString(),
}));
async function answer(text: string, pendingOrder?: AssistantOutput) {
  const r = await createRulesProvider().generate(
    { text, catalog, estimatedMinutes: null, pendingOrder },
    new AbortController().signal,
  );
  return validateAssistantOutput(r.output, catalog, text, null, pendingOrder);
}
const texts = [
  'quuero do hanrroll vegetarianos, 2 de pollo, 3 completos italianos y 7 bebidas, ademas cada orden con su porcion de papas para delivery',
  'quiero do hanrroll vegetarianos, 2 de pollo, 3 completos italianos y 7 bebidas, ademas cada orden con su porcion de papas para delivery',
];
test('both reported messages collect the four products and ask fries total/address instead of human handover', async () => {
  for (const text of texts) {
    const a = await answer(text);
    assert.equal(a.requiresHuman, false);
    assert.equal(a.reason, 'collecting_order');
    assert.deepEqual(
      Object.fromEntries(a.items.map((i) => [i.productId, i.quantity])),
      Object.fromEntries([
        [catalog[0].id, 2],
        [catalog[1].id, 2],
        [catalog[2].id, 3],
        [catalog[3].id, 7],
      ]),
    );
    assert.ok(a.missingFields.includes('quantity:' + catalog[4].id));
    assert.ok(a.missingFields.includes('deliveryAddress'));
    assert.match(a.replyDraft, /quieres en total/);
    assert.match(a.replyDraft, /dirección completa/);
  }
});
test('clarifying seven fries and the address completes one cart using real prices', async () => {
  const a = await answer(texts[0]);
  const b = await answer('7 papas para delivery a Calle Ficticia 123', a);
  assert.equal(b.requiresHuman, false);
  assert.equal(b.missingFields.length, 0);
  assert.equal(b.items.length, 5);
  assert.equal(b.items.find((i) => i.productId === catalog[4].id)?.quantity, 7);
  assert.equal(b.deliveryAddress, 'Calle Ficticia 123');
  assert.match(b.replyDraft, /47\.900 CLP/);
});
test('a vegetarian catalog selection is distinct from dietary constraints and substitutions', async () => {
  assert.equal((await answer('2 handrolls vegetarianos para retiro')).requiresHuman, false);
  for (const text of [
    'Soy vegetariano y no puedo comer carne',
    'Somos vegetarianos, revisen los ingredientes',
    '2 handrolls vegetarianos sin queso para retiro',
    '2 handrolls vegetarianos, soy alérgico al maní',
  ])
    assert.equal((await answer(text)).requiresHuman, true, text);
});
test('flavor alone without an explicit family is not guessed between handroll and sandwich', async () => {
  const a = await answer('2 de pollo para retiro');
  assert.equal(a.requiresHuman, true);
  assert.equal(a.items.length, 0);
});
