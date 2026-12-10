import { createServer } from 'node:http';
import { checkHealth } from './health';
import { createProbes } from './probes';

const probes = createProbes();
const port = Number(process.env.PORT ?? 3010);

createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    const r = await checkHealth(probes);
    res.writeHead(r.status === 'ok' ? 200 : 503, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r));
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"error":"not_found"}');
}).listen(port, '127.0.0.1', () => console.log(`api listening on 127.0.0.1:${port}`));
