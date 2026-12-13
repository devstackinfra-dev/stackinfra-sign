import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

export function createDatabasePool(connectionString: string): Pool {
  if (!connectionString) {
    throw new Error("Connection string de banco de dados não informada no ambiente.");
  }

  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function createDrizzleClient(pool: Pool): Database {
  return drizzle(pool, { schema });
}

let cachedPool: Pool | null = null;
let cachedDb: Database | null = null;
let cachedOutboxPool: Pool | null = null;
let cachedOutboxDb: Database | null = null;

export function getDb(): Database {
  if (cachedDb) return cachedDb;

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL não configurada no ambiente.");
  }

  cachedPool = createDatabasePool(url);
  cachedDb = createDrizzleClient(cachedPool);
  return cachedDb;
}

export function getOutboxDb(): Database {
  if (cachedOutboxDb) return cachedOutboxDb;

  const url = process.env.DATABASE_OUTBOX_URL;
  if (!url) {
    throw new Error("DATABASE_OUTBOX_URL não configurada no ambiente.");
  }

  cachedOutboxPool = createDatabasePool(url);
  cachedOutboxDb = createDrizzleClient(cachedOutboxPool);
  return cachedOutboxDb;
}

export async function closeDb(): Promise<void> {
  if (cachedPool) {
    await cachedPool.end();
    cachedPool = null;
    cachedDb = null;
  }
  if (cachedOutboxPool) {
    await cachedOutboxPool.end();
    cachedOutboxPool = null;
    cachedOutboxDb = null;
  }
}
