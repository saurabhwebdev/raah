import { createServer } from 'node:http';
import { createApp } from './app';
import { createProbes } from './probes';

const port = Number(process.env.PORT ?? 3010);

createServer(createApp(createProbes())).listen(port, '127.0.0.1', () =>
  console.log(`api listening on 127.0.0.1:${port}`),
);
