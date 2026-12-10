import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApiError, errorResponse } from './conventions/errors';
import { resolveRequestId } from './conventions/request-id';
import { checkHealth, type Probes } from './health';

/** `routes` maps `GET <path>` to a handler returning a JSON body; wired by later tickets (and tests). */
export type Routes = Record<string, () => Promise<unknown>>;

export function createApp(probes: Probes, routes: Routes = {}) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const requestId = resolveRequestId(req.headers);
    res.setHeader('x-request-id', requestId);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    try {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (req.method === 'GET' && path === '/health') {
        const r = await checkHealth(probes);
        send(r.status === 'ok' ? 200 : 503, r);
        return;
      }
      const route = req.method === 'GET' ? routes[path] : undefined;
      if (route) {
        send(200, await route());
        return;
      }
      throw new ApiError('not_found', 'Route not found');
    } catch (err) {
      if (!(err instanceof ApiError)) {
        console.error(JSON.stringify({ level: 'error', request_id: requestId, name: (err as Error)?.name }));
      }
      const r = errorResponse(err, requestId);
      const retry = err instanceof ApiError ? err.details.retry_after_seconds : undefined;
      send(r.status, r.body, typeof retry === 'number' ? { 'retry-after': String(retry) } : {});
    }
  };
}
