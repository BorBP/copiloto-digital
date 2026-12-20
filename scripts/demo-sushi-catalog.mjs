import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {Pool,loadDemoConfiguration,assertDemoMarker,reportFailure} from './demo-lib.mjs';

// Only fictitious DEMO SKUs are seeded; existing custom changes and all order
// snapshots remain intact. The CLI verifies the dedicated database marker.
export async function seedSushiCatalog(pool){
 const rows=JSON.parse(await readFile(new URL('../db/fixtures/sushi-catalog.json',import.meta.url),'utf8'));
 const client=await pool.connect();let inserted=0;
 try{await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock(2701050)');
  const initialized=(await client.query("SELECT 1 FROM products WHERE sku='DEMO-PROMO-30'")).rowCount>0;
  for(const item of rows){const result=await client.query(`INSERT INTO products(sku,name,price_clp,category,description,pieces,is_promotion)
   VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(sku) DO NOTHING`,[item.sku,item.name,item.priceClp,item.category,item.description,item.pieces,item.isPromotion]);inserted+=result.rowCount;}
  if(!initialized)await client.query(`UPDATE products SET category=CASE WHEN sku LIKE 'DEMO-HR-%' THEN 'handrolls' WHEN sku IN ('DEMO-BEBIDA','DEMO-AGUA') THEN 'bebidas' WHEN sku='DEMO-SALSA' THEN 'salsas' ELSE 'entradas' END,version=version+1,updated_at=now()
    WHERE category='otros' AND sku IN ('DEMO-HR-POLLO','DEMO-HR-VEG','DEMO-HR-CAM','DEMO-PAPAS','DEMO-BEBIDA','DEMO-AGUA','DEMO-SALSA')`);
  const archived=initialized?{rowCount:0}:await client.query(`UPDATE products SET active=false,version=version+1,updated_at=now() WHERE active AND category='otros' AND description='' AND
    ((sku='DEMO-COMPLETO' AND name IN ('Completo italiano','Completo italiano (demo)')) OR
     (sku='DEMO-SANDWICH' AND name IN ('Sándwich de pollo','Sándwich de pollo (demo)')) OR
     (sku='DEMO-EMPANADA' AND name IN ('Empanada de queso','Empanada de queso (demo)')))`);
  await client.query('COMMIT');return {inserted,archived:archived.rowCount};
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
async function main(){const config=await loadDemoConfiguration();const pool=new Pool({connectionString:config.DATABASE_URL,max:1});try{await assertDemoMarker(pool);const result=await seedSushiCatalog(pool);console.log(JSON.stringify({status:'prepared',kind:'fictitious-sushi-catalog',...result,ordersOrMessagesDeleted:false}));}finally{await pool.end();}}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await main().catch(reportFailure);
