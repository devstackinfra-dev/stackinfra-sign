import { migrate } from "drizzle-orm/node-postgres/migrator";
import path from "node:path";
import { createDatabasePool, createDrizzleClient } from "./client";

export async function runMigrations(
  connectionString: string,
  migrationsFolder = path.resolve(process.cwd(), "drizzle/migrations"),
): Promise<void> {
  const pool = createDatabasePool(connectionString);
  try {
    const db = createDrizzleClient(pool);
    await migrate(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}

async function main() {
  const migrationUrl = process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
  if (!migrationUrl) {
    throw new Error("Defina DATABASE_MIGRATION_URL (ou DATABASE_URL) para executar migrações.");
  }

  await runMigrations(migrationUrl);
  console.log("Migrações aplicadas com sucesso.");
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Falha ao aplicar migrações:", err);
    process.exit(1);
  });
}
