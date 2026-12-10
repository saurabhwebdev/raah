import type { IncomingMessage, ServerResponse } from 'node:http';
import { checkHealth, type Probes } from './health';

export function createApp(probes: Probes) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/health') {
      const r = await checkHealth(probes);
      res.writeHead(r.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"not_found"}');
  };
}
