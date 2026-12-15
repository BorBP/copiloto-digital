import type { Pool } from 'pg';
import type {
  AvailabilityUpdate,
  Product,
  ProductCreate,
  ProductUpdate,
} from '@copiloto/contracts';
import { transaction } from './database.js';
import { expectVersion, notFound } from './errors.js';

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  price_clp: number;
  available: boolean;
  version: number;
  updated_at: Date;
}

function product(row: ProductRow): Product {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    priceClp: row.price_clp,
    available: row.available,
    version: row.version,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listProducts(
  pool: Pool,
  options?: { limit: number; offset: number },
): Promise<Product[]> {
  const result = options
    ? await pool.query('SELECT * FROM products ORDER BY name,id LIMIT $1 OFFSET $2', [
        options.limit,
        options.offset,
      ])
    : await pool.query('SELECT * FROM products ORDER BY name,id');
  return result.rows.map(product);
}

export async function createProduct(pool: Pool, input: ProductCreate): Promise<Product> {
  const result = await pool.query(
    'INSERT INTO products(sku,name,price_clp,available) VALUES($1,$2,$3,$4) RETURNING *',
    [input.sku, input.name, input.priceClp, input.available],
  );
  return product(result.rows[0]);
}

export async function updateAvailability(
  pool: Pool,
  id: string,
  input: AvailabilityUpdate,
): Promise<Product> {
  return transaction(pool, async (client) => {
    const result = await client.query('SELECT * FROM products WHERE id=$1 FOR UPDATE', [id]);
    if (!result.rowCount) notFound('Producto');
    expectVersion(result.rows[0].version, input.expectedVersion);
    const updated = await client.query(
      'UPDATE products SET available=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING *',
      [id, input.available],
    );
    return product(updated.rows[0]);
  });
}

export async function updateProduct(
  pool: Pool,
  id: string,
  input: ProductUpdate,
): Promise<Product> {
  return transaction(pool, async (client) => {
    const current = await client.query('SELECT * FROM products WHERE id=$1 FOR UPDATE', [id]);
    if (!current.rowCount) notFound('Producto');
    expectVersion(current.rows[0].version, input.expectedVersion);
    const updated = await client.query(
      `UPDATE products SET name=$2,price_clp=$3,version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
      [id, input.name ?? current.rows[0].name, input.priceClp ?? current.rows[0].price_clp],
    );
    return product(updated.rows[0]);
  });
}
