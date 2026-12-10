import type { IncomingMessage, ServerResponse } from 'node:http';
import { checkHealth, type Probes } from './health';
import { handleConfig, type ApiDeps } from './config';

export function createApp(probes: Probes, deps?: ApiDeps) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/health') {
      const r = await checkHealth(probes);
      res.writeHead(r.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r));
      return;
    }
    if (deps && path.startsWith('/config/') && (await handleConfig(req, res, path, deps))) return;
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"not_found"}');
  };
}
