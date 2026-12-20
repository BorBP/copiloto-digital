import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {readdir,readFile} from 'node:fs/promises';import pg from 'pg';
import {createApp} from '../src/app.js';import {hashPassword} from '../src/auth.js';import {ChannelService} from '../src/channels/service.js';import {readChannelConfig} from '../src/channels/config.js';
const source=process.env['TEST_DATABASE_URL'];
test('sushi catalog and promotions preserve permissions, pricing, validity and kitchen snapshots',{skip:!source},async t=>{
 const name='copiloto_catalog_'+randomUUID().replaceAll('-','');const maintenance=new pg.Pool({connectionString:source});let pool:pg.Pool|undefined,app:ReturnType<typeof createApp>|undefined;
 try{await maintenance.query('CREATE DATABASE "'+name+'"');const url=new URL(source!);url.pathname='/'+name;pool=new pg.Pool({connectionString:url.href});
  const directory=new URL('../../../db/migrations/',import.meta.url);for(const file of(await readdir(directory)).filter(f=>/^\d+_.*\.sql$/.test(f)).sort())await pool.query(await readFile(new URL(file,directory),'utf8'));
  const config=readChannelConfig({});app=createApp({pool,channels:{config},logger:false});const tokens:Record<string,string>={};
  for(const role of ['admin','atencion','cocina']){await pool.query('INSERT INTO users(username,display_name,role,password_hash) VALUES($1,$1,$1,$2)',[role,await hashPassword('Catalog-Test-Only-123')]);tokens[role]=(await app.inject({method:'POST',url:'/auth/login',payload:{username:role,password:'Catalog-Test-Only-123'}})).json().token;}
  const call=async(method:'GET'|'POST'|'PATCH',route:string,body?:unknown,role='admin',expected=200)=>{const response=await app!.inject({method,url:route,headers:{authorization:'Bearer '+tokens[role]},...(body?{payload:body}:{})});assert.equal(response.statusCode,expected,method+' '+route+': '+response.body);return response.json();};
  let promo:any;const composition='10 piezas de salmón, 10 de pollo furai y 10 vegetarianas.';
  await t.test('admin creates an idempotent fixed-price promotion and other roles cannot edit money',async()=>{
   const body={idempotencyKey:randomUUID(),sku:'PROMO30',name:'Promo clásica 30 piezas',priceClp:13900,category:'combos',pieces:30,description:composition,isPromotion:true};
   promo=await call('POST','/products',body,'admin',201);assert.equal((await call('POST','/products',body,'admin',201)).id,promo.id);assert.equal(promo.available,true);
   for(const role of ['atencion','cocina']){await call('POST','/products',{...body,sku:'OTHER'},role,403);await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,priceClp:1},role,403);}
   await call('PATCH','/products/'+promo.id+'/availability',{available:false,expectedVersion:promo.version,priceClp:1},'cocina',422);
   assert.equal(Number((await pool!.query('SELECT count(*) FROM products')).rows[0].count),1);
  });
  await t.test('menu and natural promotion aliases use the final server price and snapshot composition',async()=>{
   const service=new ChannelService(pool!,{config});const customer=randomUUID();
   let event=(await service.ingest({channel:'whatsapp',mode:'simulated',externalEventId:randomUUID(),externalCustomerId:customer,occurredAt:new Date().toISOString(),text:'qué promociones tienen'})).event;let done=await service.process(event.id);assert.equal(done.status,'completed');assert.match((await service.outbound(done.conversationId))[0]!.body,/13\.900 CLP/);
   event=(await service.ingest({channel:'whatsapp',mode:'simulated',externalEventId:randomUUID(),externalCustomerId:customer,occurredAt:new Date().toISOString(),text:'quiero 2 promos de 30 piezas para retiro. No tengo alergias'})).event;done=await service.process(event.id);assert.ok(done.orderId);
   const order=await call('GET','/orders/'+done.orderId,undefined,'atencion');assert.equal(order.totalClp,27800);assert.equal(order.items[0].description,composition);assert.equal(order.items[0].pieces,30);
   promo=await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,priceClp:12900});
   await call('POST','/orders/'+order.id+'/confirm',{expectedVersion:order.version,idempotencyKey:randomUUID()},'atencion',409);
   assert.equal((await call('GET','/orders/'+order.id)).items[0].unitPriceClp,13900);
  });
  await t.test('composition edits block confirmation until a draft is reviewed; confirmed history stays unchanged',async()=>{
   const create=()=>call('POST','/orders',{channel:'manual',idempotencyKey:randomUUID(),deliveryMode:'retiro',items:[{productId:promo.id,quantity:1}]},'atencion',201);
   const draft=await create();promo=await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,description:'20 piezas de salmón y 10 de pollo furai.'});
   const blocked=await call('POST','/orders/'+draft.id+'/confirm',{expectedVersion:draft.version,idempotencyKey:randomUUID()},'atencion',409);assert.equal(blocked.code,'PRODUCT_CHANGED');
   const reviewed=await call('PATCH','/orders/'+draft.id,{expectedVersion:draft.version,deliveryMode:'retiro',items:[{productId:promo.id,quantity:1}]},'atencion');
   const confirmed=await call('POST','/orders/'+draft.id+'/confirm',{expectedVersion:reviewed.version,idempotencyKey:randomUUID()},'atencion');
   const snapshot=confirmed.items[0].description;promo=await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,description:'Otra composición para pedidos futuros.'});
   assert.equal((await call('GET','/orders/'+draft.id,undefined,'cocina')).items[0].description,snapshot);
   await call('PATCH','/products/'+promo.id,{expectedVersion:1,name:'No debe guardarse'},'admin',409);
  });
  await t.test('scheduled and expired offers cannot be ordered or confirmed even when stock is available',async()=>{
   const starts=new Date(Date.now()+3600000).toISOString(),ends=new Date(Date.now()+7200000).toISOString();
   const draft=await call('POST','/orders',{channel:'manual',idempotencyKey:randomUUID(),deliveryMode:'retiro',items:[{productId:promo.id,quantity:1}]},'atencion',201);
   promo=await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,promotionStartsAt:starts,promotionEndsAt:ends});assert.equal(promo.saleStatus,'scheduled');assert.equal(promo.stockAvailable,true);assert.equal(promo.available,false);
   await call('POST','/orders',{channel:'manual',idempotencyKey:randomUUID(),deliveryMode:'retiro',items:[{productId:promo.id,quantity:1}]},'atencion',422);
   await call('POST','/orders/'+draft.id+'/confirm',{expectedVersion:draft.version,idempotencyKey:randomUUID()},'atencion',409);
   promo=await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,promotionStartsAt:new Date(Date.now()-7200000).toISOString(),promotionEndsAt:new Date(Date.now()-3600000).toISOString()});assert.equal(promo.saleStatus,'expired');
   const service=new ChannelService(pool!,{config});const saved=await service.ingest({channel:'whatsapp',mode:'simulated',externalEventId:randomUUID(),externalCustomerId:randomUUID(),occurredAt:new Date().toISOString(),text:'qué promociones tienen'});const done=await service.process(saved.event.id);assert.match((await service.outbound(done.conversationId))[0]!.body,/no hay productos o promociones disponibles|no hay promociones disponibles/);
   await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,promotionStartsAt:ends,promotionEndsAt:starts},'admin',422);
   promo=await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,promotionStartsAt:null,promotionEndsAt:null});
  });
  await t.test('archiving is reversible and preserves order references; stock remains separately controlled',async()=>{
   promo=await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,active:false});assert.equal(promo.saleStatus,'archived');assert.equal(promo.available,false);assert.ok((await call('GET','/products')).some((p:any)=>p.id===promo.id));
   await call('POST','/orders',{channel:'manual',idempotencyKey:randomUUID(),deliveryMode:'retiro',items:[{productId:promo.id,quantity:1}]},'atencion',422);
   promo=await call('PATCH','/products/'+promo.id,{expectedVersion:promo.version,active:true});promo=await call('PATCH','/products/'+promo.id+'/availability',{expectedVersion:promo.version,available:false},'cocina');assert.equal(promo.saleStatus,'unavailable');
   promo=await call('PATCH','/products/'+promo.id+'/availability',{expectedVersion:promo.version,available:true},'atencion');assert.equal(promo.available,true);
  });
  await t.test('invalid promotion metadata and mass assignment are rejected',async()=>{
   for(const extra of [{isPromotion:true},{category:'arbitrary'},{pieces:0},{isPromotion:false,promotionStartsAt:new Date().toISOString()},{isPromotion:true,pieces:20,description:'Tabla',role:'admin'}])
    await call('POST','/products',{sku:randomUUID(),name:'Inválido',priceClp:1,...extra},'admin',422);
  });
  await t.test('repeating the sushi seed preserves edited prices and products deliberately restored by administration',async()=>{
   const {seedSushiCatalog}=await import('../../../scripts/demo-sushi-catalog.mjs');
   const legacy=await call('POST','/products',{sku:'DEMO-COMPLETO',name:'Completo italiano',priceClp:2800},'admin',201);
   await seedSushiCatalog(pool!);let products=await call('GET','/products');let fixture=products.find((p:any)=>p.sku==='DEMO-PROMO-30');let archived=products.find((p:any)=>p.id===legacy.id);assert.equal(archived.active,false);
   fixture=await call('PATCH','/products/'+fixture.id,{expectedVersion:fixture.version,priceClp:12300});archived=await call('PATCH','/products/'+legacy.id,{expectedVersion:archived.version,active:true});
   await seedSushiCatalog(pool!);products=await call('GET','/products');assert.equal(products.find((p:any)=>p.id===fixture.id).priceClp,12300);assert.equal(products.find((p:any)=>p.id===legacy.id).active,true);
  });
 }finally{if(app)await app.close();if(pool)await pool.end();assert.match(name,/^copiloto_catalog_[a-f0-9]{32}$/);await maintenance.query('DROP DATABASE IF EXISTS "'+name+'"');await maintenance.end();}
});
