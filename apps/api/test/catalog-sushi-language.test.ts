import test from 'node:test';import assert from 'node:assert/strict';import type {Product,AssistantOutput} from '@copiloto/contracts';
import {createRulesProvider,validateAssistantOutput} from '../src/channels/assistant.js';
const catalog:Product[]=[{id:'40000000-0000-4000-8000-000000000001',sku:'ROLL',name:'Roll de salmón 10 piezas',priceClp:5900,category:'rolls',pieces:10},
{id:'40000000-0000-4000-8000-000000000002',sku:'PROMO',name:'Promo clásica 30 piezas',priceClp:13900,isPromotion:true,pieces:30,description:'10 de salmón, 10 de pollo y 10 vegetarianas.'},
{id:'40000000-0000-4000-8000-000000000003',sku:'PROMO20',name:'Promo pareja 20 piezas',priceClp:11900,isPromotion:true,pieces:20,description:'Dos rolls.'}].map(p=>({...p,available:true,active:true,version:1,updatedAt:new Date().toISOString()}));
async function answer(text:string,pendingOrder?:AssistantOutput){const r=await createRulesProvider().generate({text,catalog,estimatedMinutes:null,pendingOrder},new AbortController().signal);return validateAssistantOutput(r.output,catalog,text,null,pendingOrder);}
test('sushi roll plurals and promotion sizes identify the correct SKU and final total',async()=>{
 const roll=await answer('quiero 2 rolls de salmón para retiro');assert.equal(roll.requiresHuman,false);assert.match(roll.replyDraft,/11\.800 CLP/);
 const promo=await answer('quiero 2 promos de 30 piezas para retiro');assert.equal(promo.requiresHuman,false);assert.equal(promo.items[0].productId,catalog[1].id);assert.match(promo.replyDraft,/27\.800 CLP/);
});
test('promotion menu contains server composition and sushi emoji clarification does not treat piece count as quantity',async()=>{
 const menu=await answer('qué promociones tienen');assert.equal(menu.intent,'faq');assert.match(menu.replyDraft,/10 de salmón/);
 const emoji=await answer('2 🍱 para retiro');assert.equal(emoji.requiresHuman,false);assert.ok(emoji.missingFields.some(f=>f.startsWith('emojiChoice:')));
 const clarified=await answer('Promo clásica 30 piezas',emoji);assert.equal(clarified.requiresHuman,false);assert.equal(clarified.items[0].quantity,2);assert.deepEqual(clarified.missingFields,['emojiConfirmation']);
 const roll=await answer('1 🍣 para retiro');assert.equal(roll.items[0].productId,catalog[0].id);assert.ok(roll.missingFields.includes('emojiConfirmation'));
});
