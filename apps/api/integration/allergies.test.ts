import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {readdir,readFile} from 'node:fs/promises';import pg from 'pg';
import {createApp} from '../src/app.js';import {hashPassword} from '../src/auth.js';import {ChannelService} from '../src/channels/service.js';import {readChannelConfig} from '../src/channels/config.js';
const source=process.env['TEST_DATABASE_URL'];
test('allergy conversation excludes whole products and gates kitchen confirmation',{skip:!source},async t=>{
 const name='copiloto_allergy_'+randomUUID().replaceAll('-','');const maintenance=new pg.Pool({connectionString:source});let pool:pg.Pool|undefined,app:ReturnType<typeof createApp>|undefined;
 try{
  await maintenance.query('CREATE DATABASE "'+name+'"');const url=new URL(source!);url.pathname='/'+name;pool=new pg.Pool({connectionString:url.href});
  const directory=new URL('../../../db/migrations/',import.meta.url);for(const file of(await readdir(directory)).filter(f=>/^\d+_.*\.sql$/.test(f)).sort())await pool.query(await readFile(new URL(file,directory),'utf8'));
  const config=readChannelConfig({});app=createApp({pool,channels:{config},logger:false});const tokens:Record<string,string>={};
  for(const role of ['admin','atencion','cocina']){await pool.query('INSERT INTO users(username,display_name,role,password_hash) VALUES($1,$1,$1,$2)',[role,await hashPassword('Allergy-Fixture-Only-123')]);tokens[role]=(await app.inject({method:'POST',url:'/auth/login',payload:{username:role,password:'Allergy-Fixture-Only-123'}})).json().token;}
  const call=async(method:'GET'|'POST'|'PATCH',route:string,body?:unknown,role='atencion',expected=200)=>{const response=await app!.inject({method,url:route,headers:{authorization:'Bearer '+tokens[role]},...(body?{payload:body}:{})});assert.equal(response.statusCode,expected,method+' '+route+': '+response.body);return response.json();};
  const milk=await call('POST','/products',{sku:'MILK',name:'Roll de salmón',description:'Salmón con queso crema',priceClp:5900,allergens:['pescado','leche']},'admin',201);
  const veg=await call('POST','/products',{sku:'VEG',name:'Roll vegetariano',description:'Pepino y zanahoria',priceClp:4900},'admin',201);
  let service=new ChannelService(pool,{config});
  const incoming=async(text:string,customer:string)=>{const saved=await service.ingest({channel:'whatsapp',mode:'simulated',externalEventId:randomUUID(),externalCustomerId:customer,occurredAt:new Date().toISOString(),text});const event=await service.process(saved.event.id);return {event,output:(await service.outbound(event.conversationId)).find(o=>o.eventId===event.id)!};};
  await t.test('question, declaration, exclusion and consent survive service restart without duplicate orders',async()=>{
   const customer=randomUUID();const first=await incoming('quiero 2 roll de salmón y 1 roll vegetariano para retiro',customer);assert.equal(first.event.orderId,null);assert.match(first.output.body,/alergia o intolerancia/);assert.equal(first.output.status,'pending');
   const allergy=await incoming('soy alérgico a la leche',customer);assert.equal(allergy.event.orderId,null);assert.equal(allergy.event.status,'completed');assert.match(allergy.output.body,/Excluí del pedido: Roll de salmón/);assert.match(allergy.output.body,/4\.900/);
   service=new ChannelService(pool!,{config});const yes=await incoming('sí, confirmo',customer);assert.ok(yes.event.orderId);const order=await call('GET','/orders/'+yes.event.orderId);assert.equal(order.status,'borrador');assert.equal(order.totalClp,4900);assert.equal(order.items.length,1);assert.equal(order.items[0].productId,veg.id);assert.deepEqual(order.allergy.allergens,['leche']);assert.deepEqual(order.allergy.excludedProductIds,[milk.id]);
   await service.process(yes.event.id);assert.equal(Number((await pool!.query('SELECT count(*) FROM orders WHERE conversation_id=$1',[yes.event.conversationId])).rows[0].count),1);
   const blocked=await call('POST','/orders/'+order.id+'/confirm',{expectedVersion:order.version,idempotencyKey:randomUUID()},'atencion',409);assert.equal(blocked.code,'ALLERGY_REVIEW_REQUIRED');
   const changed=await call('PATCH','/orders/'+order.id,{expectedVersion:order.version,deliveryMode:'retiro',items:[{productId:milk.id,quantity:1}],notes:''});assert.deepEqual(changed.allergy.allergens,['leche']);
   const conflict=await call('POST','/orders/'+order.id+'/confirm',{expectedVersion:changed.version,idempotencyKey:randomUUID(),allergyReviewAcknowledged:true},'atencion',409);assert.equal(conflict.code,'ALLERGEN_CONFLICT');
   const restored=await call('PATCH','/orders/'+order.id,{expectedVersion:changed.version,deliveryMode:'retiro',items:[{productId:veg.id,quantity:1}]});
   await call('POST','/orders/'+order.id+'/confirm',{expectedVersion:restored.version,idempotencyKey:randomUUID(),allergyReviewAcknowledged:true},'cocina',403);
   const confirmed=await call('POST','/orders/'+order.id+'/confirm',{expectedVersion:restored.version,idempotencyKey:randomUUID(),allergyReviewAcknowledged:true});assert.equal(confirmed.status,'confirmado');assert.deepEqual((await call('GET','/orders/'+order.id,undefined,'cocina')).allergy.allergens,['leche']);
  });
  await t.test('negative answer creates the pending cart, while a new order asks again',async()=>{
   const customer=randomUUID();await incoming('quiero 1 roll vegetariano para retiro',customer);const yes=await incoming('sí',customer);assert.equal(yes.event.orderId,null);assert.match(yes.output.body,/qué alimento eres alérgico/);
   const no=await incoming('no tengo alergias',customer);assert.ok(no.event.orderId);assert.equal((await call('GET','/orders/'+no.event.orderId)).allergy,null);
   assert.equal((await incoming('quiero 1 roll vegetariano para retiro',customer)).event.orderId,null);
  });
  await t.test('all products excluded cannot create an empty draft; another selection retains the allergy',async()=>{
   const customer=randomUUID();const first=await incoming('quiero 1 roll de salmón para retiro, soy alérgico a la leche',customer);assert.equal(first.event.orderId,null);assert.match(first.output.body,/No crearé un pedido vacío/);
   assert.equal((await incoming('sí, confirmo',customer)).event.orderId,null);await incoming('1 roll vegetariano para retiro',customer);const done=await incoming('confirmo',customer);assert.ok(done.event.orderId);assert.deepEqual((await call('GET','/orders/'+done.event.orderId)).allergy.allergens,['leche']);
  });
  await t.test('allergen metadata updates follow catalog role and version checks',async()=>{
   await call('PATCH','/products/'+veg.id,{expectedVersion:veg.version,allergens:['sésamo']},'atencion',403);
   const edited=await call('PATCH','/products/'+veg.id,{expectedVersion:veg.version,allergens:['sésamo']},'admin');assert.deepEqual(edited.allergens,['sésamo']);
   await call('PATCH','/products/'+veg.id,{expectedVersion:edited.version,allergens:Array(21).fill('kiwi')},'admin',422);
  });
  await t.test('ingredient omissions remain automatic, persist across restart and reach kitchen as line notes',async()=>{
   const completo=await call('POST','/products',{sku:'COMPLETO',name:'Completo italiano',description:'Pan, vienesa, tomate y palta',priceClp:2800},'admin',201);
   const customer=randomUUID();const first=await incoming('quiero un completo sin tomate y 1 roll vegetariano para retiro',customer);assert.equal(first.event.status,'completed');assert.equal(first.event.orderId,null);assert.match(first.output.body,/Sin tomate/);assert.match(first.output.body,/alergia o intolerancia/);
   service=new ChannelService(pool!,{config});const no=await incoming('no tengo alergias',customer);assert.equal(no.event.orderId,null);assert.match(no.output.body,/Confirmas los productos y sus indicaciones/);
   const yes=await incoming('sí, confirmo',customer);assert.ok(yes.event.orderId);const order=await call('GET','/orders/'+yes.event.orderId);assert.equal(order.totalClp,7700);assert.equal(order.items.find((item:any)=>item.productId===completo.id).notes,'Sin tomate');assert.equal(order.items.find((item:any)=>item.productId===veg.id).notes,'');assert.equal(order.allergy,null);
   await service.process(yes.event.id);assert.equal(Number((await pool!.query('SELECT count(*) FROM orders WHERE conversation_id=$1',[yes.event.conversationId])).rows[0].count),1);
   await call('POST','/orders/'+order.id+'/confirm',{expectedVersion:order.version,idempotencyKey:randomUUID()});assert.equal((await call('GET','/orders/'+order.id,undefined,'cocina')).items.find((item:any)=>item.productId===completo.id).notes,'Sin tomate');
   const other=randomUUID();await incoming('quiero 1 completo y 1 roll vegetariano para retiro',other);const unclear=await incoming('sin cebolla',other);assert.equal(unclear.event.status,'completed');assert.match(unclear.output.body,/qué producto aplico/);
   const clarified=await incoming('el completo',other);assert.equal(clarified.event.status,'completed');await incoming('no tengo alergias',other);const complete=await incoming('confirmo',other);assert.ok(complete.event.orderId);assert.equal((await call('GET','/orders/'+complete.event.orderId)).items.find((item:any)=>item.productId===completo.id).notes,'Sin cebolla');
  });
 }finally{if(app)await app.close();if(pool)await pool.end();assert.match(name,/^copiloto_allergy_[a-f0-9]{32}$/);await maintenance.query('DROP DATABASE IF EXISTS "'+name+'"');await maintenance.end();}
});
