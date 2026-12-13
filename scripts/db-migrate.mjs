import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const connectionString = process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
if (!connectionString) {
  console.error("Defina DATABASE_MIGRATION_URL (ou DATABASE_URL) para executar migrações.");
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString,
  max: 2,
  connectionTimeoutMillis: 10_000,
});

try {
  const db = drizzle(pool);
  await migrate(db, {
    migrationsFolder: path.resolve(process.cwd(), "drizzle/migrations"),
  });
  console.log("Migrações aplicadas com sucesso.");
} finally {
  await pool.end();
}
