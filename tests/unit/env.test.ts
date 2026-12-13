import { describe, expect, it } from "vitest";
import { parseBaseEnv } from "@/shared/validation/env";

describe("parseBaseEnv", () => {
  it("applies safe defaults when variables are omitted", () => {
    const env = parseBaseEnv({});

    expect(env).toEqual({
      NODE_ENV: "development",
      APP_URL: "http://localhost:3000",
      LOG_LEVEL: "info",
    });
  });

  it("rejects invalid APP_URL", () => {
    expect(() =>
      parseBaseEnv({
        APP_URL: "not-a-url",
      }),
    ).toThrow();
  });
});
