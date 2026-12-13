export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "RESOURCE_NOT_FOUND"
  | "STATE_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "RATE_LIMITED"
  | "DOCUMENT_REJECTED"
  | "INTERNAL_ERROR";

export interface ApiErrorPayload {
  error: {
    code: ApiErrorCode;
    message: string;
    request_id: string;
    details?: Record<string, unknown>;
  };
}

export function createApiErrorPayload(
  code: ApiErrorCode,
  message: string,
  requestId: string,
  details?: Record<string, unknown>,
): ApiErrorPayload {
  return {
    error: {
      code,
      message,
      request_id: requestId,
      ...(details ? { details } : {}),
    },
  };
}
