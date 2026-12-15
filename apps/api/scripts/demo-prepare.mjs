import { prepareDemoDatabase } from '../dist/demo-database.js';

const connectionString = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!connectionString) throw new Error('Define DATABASE_URL_UNPOOLED o DATABASE_URL.');
const reset = await prepareDemoDatabase(connectionString);
console.log(
  reset ? 'Demo reiniciada con sus datos iniciales.' : 'Demo en uso: conserva sus datos.',
);
