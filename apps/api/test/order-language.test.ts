import test from 'node:test';
import assert from 'node:assert/strict';
import type { Product, AssistantOutput } from '@copiloto/contracts';
import { createRulesProvider, validateAssistantOutput } from '../src/channels/assistant.js';
const catalog: Product[] = [
  'Handroll de pollo',
  'Papas fritas',
  'Bebida 350 ml',
  'Completo italiano',
].map((name, i) => ({
  id: `10000000-0000-4000-8000-00000000000${i + 1}`,
  name,
  sku: 'TEST-' + i,
  priceClp: [3500, 2500, 1200, 2800][i],
  available: true,
  version: 1,
  updatedAt: new Date().toISOString(),
}));
async function answer(text: string, pendingOrder?: AssistantOutput) {
  const result = await createRulesProvider().generate(
    { text, catalog, estimatedMinutes: null, pendingOrder },
    new AbortController().signal,
  );
  return validateAssistantOutput(result.output, catalog, text, null, pendingOrder);
}
test('the customer order wins over category FAQ, preserving all explicit quantities', async () => {
  const a = await answer('quiero dos handrolls de pollo y unas papas ademas de 3 bebidas');
  assert.equal(a.intent, 'order');
  assert.equal(a.requiresHuman, false);
  assert.equal(a.reason, 'collecting_order');
  assert.deepEqual(
    a.items.map((i) => [i.productId, i.quantity]),
    [
      [catalog[0].id, 2],
      [catalog[2].id, 3],
    ],
  );
  assert.ok(a.missingFields.includes('quantity:' + catalog[1].id));
  assert.match(a.replyDraft, /Cuántas porciones de Papas fritas/);
  assert.match(a.replyDraft, /retiro o delivery/);
});
test('350 and 350ml refinements update the beverage quantity rather than lose or duplicate the cart', async () => {
  let a = await answer('quiero dos handrolls de pollo y unas papas ademas de 3 bebidas');
  for (const text of ['3 bebidas de 350', '3 bebidas de 350 ml']) {
    a = await answer(text, a);
    assert.equal(a.items.find((i) => i.productId === catalog[0].id)?.quantity, 2);
    assert.equal(a.items.filter((i) => i.productId === catalog[2].id).length, 1);
    assert.equal(a.items.find((i) => i.productId === catalog[2].id)?.quantity, 3);
  }
  a = await answer('una porcion para retiro', a);
  assert.equal(a.requiresHuman, false);
  assert.equal(a.missingFields.length, 0);
  assert.equal(a.items.find((i) => i.productId === catalog[1].id)?.quantity, 1);
  assert.match(a.replyDraft, /13\.100 CLP/);
});
test('standalone beverage orders ask modality then complete on the next turn', async () => {
  for (const text of ['3 bebidas', '3 bebidas de 350', '3 bebidas de 350 ml']) {
    let a = await answer(text);
    assert.equal(a.items[0].quantity, 3);
    assert.equal(a.intent, 'order');
    assert.ok(a.missingFields.includes('deliveryMode'));
    a = await answer('para retiro', a);
    assert.equal(a.missingFields.length, 0);
    assert.equal(a.deliveryMode, 'retiro');
    assert.match(a.replyDraft, /3\.600 CLP/);
  }
});
test('explicit complete request starts a new cart; prices/questions and unsafe items stay separate', async () => {
  const a = await answer('3 bebidas');
  const b = await answer('Quiero 2 Completo italiano para retiro', a);
  assert.equal(b.items.length, 1);
  assert.equal(b.items[0].productId, catalog[3].id);
  assert.equal((await answer('¿Cuánto cuestan 3 bebidas de 350 ml?')).intent, 'faq');
  for (const text of [
    '2 handrolls de pollo y 1 pizza para retiro',
    '0 bebidas para retiro',
    '101 bebidas para retiro',
    '2 handrolls de pollo sin tomate para retiro',
  ])
    assert.equal((await answer(text)).requiresHuman, true, text);
});
test('a generic beverage does not choose between different sizes', async () => {
  const other = {
    ...catalog[2],
    id: '20000000-0000-4000-8000-000000000001',
    name: 'Bebida 500 ml',
  };
  const result = await createRulesProvider().generate(
    { text: '3 bebidas', catalog: [...catalog, other], estimatedMinutes: null },
    new AbortController().signal,
  );
  assert.equal(
    validateAssistantOutput(result.output, [...catalog, other], '3 bebidas').requiresHuman,
    true,
  );
});
