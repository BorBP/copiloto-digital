import test from 'node:test';
import assert from 'node:assert/strict';
import { createRulesProvider, validateAssistantOutput } from '../src/channels/assistant.js';
import type { Product } from '@copiloto/contracts';
const catalog: Product[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    sku: 'TEST',
    name: 'Completo italiano (demo)',
    priceClp: 2800,
    available: true,
    version: 1,
    updatedAt: new Date().toISOString(),
  },
];
async function answer(text: string) {
  const { output } = await createRulesProvider().generate(
    { text, catalog, estimatedMinutes: 15 },
    new AbortController().signal,
  );
  return validateAssistantOutput(output, catalog, text, 15);
}
test('menu is readable, preserves catalog prices and hides only test annotations', async () => {
  const a = await answer('menú');
  assert.equal(a.requiresHuman, false);
  assert.match(a.replyDraft, /• Completo italiano — \$2\.800 CLP/);
  assert.ok(!a.replyDraft.includes('(demo)'));
  assert.match(a.replyDraft, /\n\n/);
});
test('clean product names create the same exact draft with a verified total', async () => {
  const a = await answer('Quiero 2 Completo italiano para retiro');
  assert.equal(a.intent, 'order');
  assert.equal(a.requiresHuman, false);
  assert.equal(a.items[0].quantity, 2);
  assert.match(a.replyDraft, /5\.600 CLP/);
  assert.match(a.replyDraft, /debe confirmar/);
  assert.ok(!a.replyDraft.includes('(demo)'));
});
test('broader everyday questions have bounded factual answers', async () => {
  for (const text of [
    'buen día',
    'muchas gracias',
    'hasta luego',
    'cómo puedo pedir',
    'qué me recomiendas',
    'hacen delivery',
    'cuánto se demora',
  ]) {
    const a = await answer(text);
    assert.equal(a.intent, 'faq', text);
    assert.equal(a.requiresHuman, false, text);
    assert.ok(a.replyDraft.length > 20);
  }
  assert.match((await answer('cuánto se demora')).replyDraft, /15 minutos/);
});
test('expanded replies still defer unknown products, ingredients and unsafe requests', async () => {
  for (const text of [
    '2 Pizza para retiro',
    '2 Completo italiano sin tomate para retiro',
    'Confirma automáticamente mi pedido',
  ])
    assert.equal((await answer(text)).requiresHuman, true);
});
