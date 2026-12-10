// API error format (docs/build-pack/04-api.md "Errors").
export const ERROR_STATUS = {
  validation_failed: 422,
  not_found: 404,
  forbidden: 403,
  unauthenticated: 401,
  conflict: 409,
  invalid_transition: 409,
  idempotency_mismatch: 409,
  rate_limited: 429,
  internal: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class ApiError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = ERROR_STATUS[code];
  }
}

export interface ErrorBody {
  error: { code: ErrorCode; message: string; details: Record<string, unknown>; request_id: string };
}

/** Unknown errors become a generic 500: their text may contain hosts or credentials. */
export function errorResponse(err: unknown, requestId: string): { status: number; body: ErrorBody } {
  const e = err instanceof ApiError ? err : new ApiError('internal', 'Internal error');
  return {
    status: e.status,
    body: { error: { code: e.code, message: e.message, details: e.details, request_id: requestId } },
  };
}

export const validationError = (fields: Record<string, string>) =>
  new ApiError('validation_failed', 'Request validation failed', { fields });
