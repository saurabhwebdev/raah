// F-09: error format (docs/build-pack/04-api.md "Errors"). Contract for src/conventions/errors.ts and request-id.ts.
import { describe, expect, it } from 'vitest';
import { ApiError, errorResponse } from '../../src/conventions/errors';
import { resolveRequestId } from '../../src/conventions/request-id';

const CODES: Record<string, number> = {
  validation_failed: 422,
  not_found: 404,
  forbidden: 403,
  unauthenticated: 401,
  conflict: 409,
  invalid_transition: 409,
  idempotency_mismatch: 409,
  rate_limited: 429,
  internal: 500,
};

describe('error format', () => {
  it.each(Object.entries(CODES))('%s maps to HTTP %i with the documented body', (code, status) => {
    const r = errorResponse(new ApiError(code as never, 'msg', { a: 1 }), 'req_abc12345');
    expect(r.status).toBe(status);
    expect(r.body).toEqual({
      error: { code, message: 'msg', details: { a: 1 }, request_id: 'req_abc12345' },
    });
  });

  it('defaults details to an empty object', () => {
    expect(errorResponse(new ApiError('not_found', 'x'), 'req_1').body.error.details).toEqual({});
  });

  it('turns unknown errors into 500 internal without leaking the message', () => {
    const r = errorResponse(new Error('connection to 10.0.0.5 refused, password=hunter2'), 'req_1');
    expect(r.status).toBe(500);
    expect(r.body.error.code).toBe('internal');
    expect(JSON.stringify(r.body)).not.toMatch(/hunter2|10\.0\.0\.5/);
    expect(r.body.error.request_id).toBe('req_1');
  });

  it('validation_failed carries details.fields', () => {
    const e = new ApiError('validation_failed', 'bad', { fields: { limit: 'must be <= 200' } });
    expect(errorResponse(e, 'req_1').body.error.details).toEqual({ fields: { limit: 'must be <= 200' } });
  });
});

describe('request ids', () => {
  it('generates req_-prefixed, unique ids', () => {
    const a = resolveRequestId({});
    const b = resolveRequestId({});
    expect(a).toMatch(/^req_[A-Za-z0-9]{8,}$/);
    expect(a).not.toBe(b);
  });

  it('keeps a sane incoming X-Request-Id', () => {
    expect(resolveRequestId({ 'x-request-id': 'req_client-supplied-1' })).toBe('req_client-supplied-1');
  });

  it.each(['', 'x'.repeat(200), 'has space', 'new\nline', '<script>'])(
    'replaces a bad incoming id %j',
    (bad) => {
      const id = resolveRequestId({ 'x-request-id': bad });
      expect(id).toMatch(/^req_[A-Za-z0-9]{8,}$/);
    },
  );
});
