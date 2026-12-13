import { describe, expect, it } from "vitest";
import { createApiErrorPayload } from "@/shared/errors/api-error";

describe("createApiErrorPayload", () => {
  it("formats standard API error response with request_id", () => {
    const payload = createApiErrorPayload("VALIDATION_ERROR", "Dados inválidos", "req_123", {
      field: "email",
    });

    expect(payload).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Dados inválidos",
        request_id: "req_123",
        details: { field: "email" },
      },
    });
  });

  it("omits details when not provided", () => {
    const payload = createApiErrorPayload("UNAUTHENTICATED", "Não autenticado", "req_456");

    expect(payload).toEqual({
      error: {
        code: "UNAUTHENTICATED",
        message: "Não autenticado",
        request_id: "req_456",
      },
    });
  });
});
