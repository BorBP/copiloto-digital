import type {Pool,PoolClient} from 'pg';
import {productCreateSchema,type AvailabilityUpdate,type Product,type ProductCreate,type ProductUpdate} from '@copiloto/contracts';
import type {Actor} from './auth.js';
import {command,transaction} from './database.js';
import {ApiError,expectVersion,notFound} from './errors.js';
import {readProduct,readProducts} from './catalog-data.js';

export const listProducts=(pool:Pool):Promise<Product[]>=>readProducts(pool);
async function insertProduct(client:PoolClient,input:ProductCreate){
  const result=await client.query(`INSERT INTO products(sku,name,price_clp,available,category,description,pieces,active,is_promotion,promotion_starts_at,promotion_ends_at,allergens)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [input.sku,input.name,input.priceClp,input.available,input.category,input.description,input.pieces,input.active,input.isPromotion,input.promotionStartsAt,input.promotionEndsAt,input.allergens]);
  return readProduct(client,result.rows[0].id);
}
export async function createProduct(pool:Pool,input:ProductCreate,actor?:Actor):Promise<Product>{
  if(actor&&input.idempotencyKey)return (await command(pool,actor,input.idempotencyKey,'create-product',input,client=>insertProduct(client,input))).data;
  return transaction(pool,client=>insertProduct(client,input));
}
export async function updateAvailability(pool:Pool,id:string,input:AvailabilityUpdate):Promise<Product>{
  return transaction(pool,async client=>{
    const row=(await client.query('SELECT version FROM products WHERE id=$1 FOR UPDATE',[id])).rows[0];if(!row)notFound('Producto');
    expectVersion(row.version,input.expectedVersion);
    await client.query('UPDATE products SET available=$2,version=version+1,updated_at=now() WHERE id=$1',[id,input.available]);return readProduct(client,id);
  });
}
export async function updateProduct(pool:Pool,id:string,input:ProductUpdate):Promise<Product>{
  return transaction(pool,async client=>{
    const row=(await client.query('SELECT * FROM products WHERE id=$1 FOR UPDATE',[id])).rows[0];if(!row)notFound('Producto');expectVersion(row.version,input.expectedVersion);
    const merged={sku:row.sku,name:input.name??row.name,priceClp:input.priceClp??row.price_clp,available:row.available,
      category:input.category??row.category,description:input.description??row.description,pieces:input.pieces===undefined?row.pieces:input.pieces,
      active:input.active??row.active,isPromotion:input.isPromotion??row.is_promotion,allergens:input.allergens??row.allergens,
      promotionStartsAt:input.promotionStartsAt===undefined?row.promotion_starts_at?.toISOString()??null:input.promotionStartsAt,
      promotionEndsAt:input.promotionEndsAt===undefined?row.promotion_ends_at?.toISOString()??null:input.promotionEndsAt};
    const parsed=productCreateSchema.safeParse(merged);if(!parsed.success)throw new ApiError(422,'INVALID_PROMOTION','Revisa las fechas y el tipo de promoción.');
    await client.query(`UPDATE products SET name=$2,price_clp=$3,category=$4,description=$5,pieces=$6,active=$7,is_promotion=$8,promotion_starts_at=$9,promotion_ends_at=$10,allergens=$11,version=version+1,updated_at=now() WHERE id=$1`,
      [id,merged.name,merged.priceClp,merged.category,merged.description,merged.pieces,merged.active,merged.isPromotion,merged.promotionStartsAt,merged.promotionEndsAt,merged.allergens]);
    return readProduct(client,id);
  });
}
