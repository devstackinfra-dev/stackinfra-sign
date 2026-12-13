import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const authRateLimits = pgTable(
  "auth_rate_limits",
  {
    keyHash: text("key_hash").primaryKey(),
    attempts: integer("attempts").notNull().default(0),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull().defaultNow(),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("auth_rate_limits_window_idx").on(table.windowStartedAt),
    index("auth_rate_limits_blocked_until_idx").on(table.blockedUntil),
  ],
);

export type AuthRateLimitRow = typeof authRateLimits.$inferSelect;
export type NewAuthRateLimitRow = typeof authRateLimits.$inferInsert;
