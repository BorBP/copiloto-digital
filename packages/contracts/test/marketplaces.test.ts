import test from 'node:test';
import assert from 'node:assert/strict';
import { externalOrderInputSchema, marketplaceEventSchema, marketplaceMappingSchema, marketplaceCommandSchema } from '../src/marketplaces.ts';
const input={channel:'uber_eats',storeId:'s',externalOrderId:'o',externalStatus:'CREATED',occurredAt:'2026-11-02T12:00:00Z',
  currency:'CLP',moneyScale:1,totalAmount:1500,deliveryMode:'retiro',items:[{externalProductId:'sku',name:'Completo',quantity:1,unitAmount:1500,lineAmount:1500}]};
test('provider financial snapshots require an explicit scale and safe integer amounts',()=>{
  assert.equal(externalOrderInputSchema.parse(input).moneyScale,1);
  assert.equal(externalOrderInputSchema.safeParse({...input,moneyScale:0}).success,false);
  assert.equal(externalOrderInputSchema.safeParse({...input,totalAmount:Number.MAX_SAFE_INTEGER+1}).success,false);
  assert.equal(externalOrderInputSchema.safeParse({...input,totalAmount:1.5}).success,false);
  assert.equal(externalOrderInputSchema.safeParse({...input,confirmed:true}).success,false);
});
test('provider order and envelope identities must match',()=>{
  const event={channel:'uber_eats',environment:'sandbox',storeId:'s',externalOrderId:'o',externalEventId:'evt',occurredAt:input.occurredAt,kind:'order',order:input};
  assert.equal(marketplaceEventSchema.safeParse(event).success,true);
  assert.equal(marketplaceEventSchema.safeParse({...event,storeId:'other'}).success,false);
});
test('external mappings require explicit product or reviewed note and rejection requires a reason',()=>{
  const mapping={channel:'pedidosya',environment:'sandbox',storeId:'s',externalProductId:'sku',kind:'modifier',productId:null,asNote:true};
  assert.equal(marketplaceMappingSchema.safeParse(mapping).success,true);
  assert.equal(marketplaceMappingSchema.safeParse({...mapping,asNote:false}).success,false);
  assert.equal(marketplaceCommandSchema.safeParse({action:'reject',idempotencyKey:'a88670c7-c841-4928-a8be-16c2e1ad9b03',reason:''}).success,false);
});
