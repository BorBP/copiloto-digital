import type {Pool,PoolClient} from 'pg';
import type {Product} from '@copiloto/contracts';
export const saleAvailableSql=`(p.available AND p.active AND (NOT p.is_promotion OR
  ((p.promotion_starts_at IS NULL OR p.promotion_starts_at<=statement_timestamp()) AND
   (p.promotion_ends_at IS NULL OR p.promotion_ends_at>statement_timestamp()))))`;
export const saleStatusSql=`CASE WHEN NOT p.active THEN 'archived'
  WHEN p.is_promotion AND p.promotion_starts_at>statement_timestamp() THEN 'scheduled'
  WHEN p.is_promotion AND p.promotion_ends_at<=statement_timestamp() THEN 'expired'
  WHEN NOT p.available THEN 'unavailable' ELSE 'available' END`;
const columns=`p.id,p.sku,p.name,p.price_clp AS "priceClp",${saleAvailableSql} AS available,p.available AS "stockAvailable",
  p.category,p.description,p.pieces,p.active,p.allergens,p.is_promotion AS "isPromotion",p.promotion_starts_at AS "promotionStartsAt",
  p.promotion_ends_at AS "promotionEndsAt",${saleStatusSql} AS "saleStatus",p.version,p.updated_at AS "updatedAt"`;
export async function readProducts(client:Pool|PoolClient,activeOnly=false,lock=false):Promise<Product[]>{
  const result=await client.query(`SELECT ${columns} FROM products p ${activeOnly?'WHERE p.active':''}
    ORDER BY ${activeOnly?'p.id':'p.name,p.id'} ${activeOnly?'LIMIT 101':''} ${lock?'FOR SHARE OF p':''}`);
  if(activeOnly&&result.rows.length>100)throw new Error('CATALOG_LIMIT');
  return result.rows.map(row=>({...row,updatedAt:row.updatedAt.toISOString(),promotionStartsAt:row.promotionStartsAt?.toISOString()??null,promotionEndsAt:row.promotionEndsAt?.toISOString()??null}));
}
export async function readProduct(client:Pool|PoolClient,id:string):Promise<Product>{
  const row=(await client.query(`SELECT ${columns} FROM products p WHERE p.id=$1`,[id])).rows[0];
  return {...row,updatedAt:row.updatedAt.toISOString(),promotionStartsAt:row.promotionStartsAt?.toISOString()??null,promotionEndsAt:row.promotionEndsAt?.toISOString()??null};
}
