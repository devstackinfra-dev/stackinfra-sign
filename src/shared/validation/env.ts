import { z } from "zod";

export const baseEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type BaseEnv = z.infer<typeof baseEnvSchema>;

export function parseBaseEnv(source: Record<string, string | undefined> = process.env): BaseEnv {
  return baseEnvSchema.parse({
    NODE_ENV: source.NODE_ENV,
    APP_URL: source.APP_URL,
    LOG_LEVEL: source.LOG_LEVEL,
  });
}
