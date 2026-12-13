import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "./client";

const uuidSchema = z.string().uuid();

export const TENANT_CONTEXT_SETTING = "app.current_tenant_id";

export type DatabaseTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Executa uma callback dentro de uma transação PostgreSQL com o contexto
 * de tenant isolado via `set_config(..., is_local = true)` (equivalente a SET LOCAL).
 *
 * Ao finalizar ou reverter a transação, o PostgreSQL descarta automaticamente
 * a configuração na conexão, evitando vazamento entre requisições no pool.
 */
export async function withTenantTransaction<T>(
  db: Database,
  tenantId: string,
  fn: (tx: DatabaseTransaction) => Promise<T>,
): Promise<T> {
  const validatedTenantId = uuidSchema.parse(tenantId);

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config(${TENANT_CONTEXT_SETTING}, ${validatedTenantId}, true)`,
    );
    return fn(tx);
  });
}
