import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import fstatic from '@fastify/static';
import cookie from '@fastify/cookie';
import { timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Deduper, fromHook, type OfficeEvent } from './events.js';
import { applyEvent, createState, setTitles, tick, type OfficeState } from './state.js';
import { DemoSimulator, DEMO_DECISION } from './demo.js';
import { fetchGithub, loadToken } from './github.js';
import { Store } from './db.js';
import { AGENTS, DEPTS } from './roster.js';

const here = fileURLToPath(new URL('.', import.meta.url));

export interface Options {
  token: string;
  databaseUrl?: string;
  repo?: string;
  githubToken?: string;
  pollMs?: number;
  budget?: number | null;
  publicDir?: string;
  migrationsDir?: string;
  logger?: boolean;
}

function safeEq(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function buildApp(
  o: Options,
): Promise<{ app: FastifyInstance; state: () => OfficeState; ingest: (e: OfficeEvent) => void }> {
  if (!o.token || o.token.length < 16) throw new Error('OFFICE_TOKEN must be set (16+ chars)');
  // Query strings are dropped from logs so the access token (?token=) never reaches them.
  const logger = o.logger
    ? {
        serializers: {
          req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url.split('?')[0] }),
        },
      }
    : false;
  const app = Fastify({ logger, bodyLimit: 256 * 1024 });
  await app.register(cookie);
  await app.register(websocket);

  const live = createState(false);
  const demo = createState(true);
  live.spend.budget = o.budget ?? null;
  demo.spend.budget = o.budget ?? null;
  let demoOn = false;
  const current = () => (demoOn ? demo : live);

  const store = new Store(o.databaseUrl, o.migrationsDir ?? join(here, '..', 'migrations'));
  await store.init();
  for (const ev of await store.recent()) applyEvent(live, ev);
  tick(live);

  // ---- broadcast (throttled)
  const clients = new Set<{ send: (s: string) => void; readyState: number }>();
  let pending = false;
  const snapshot = () => {
    const s = current();
    const github = demoOn ? { ...s.github, decisions: [DEMO_DECISION, ...s.github.decisions] } : s.github;
    return JSON.stringify({ type: 'snapshot', depts: DEPTS, roster: AGENTS, state: { ...s, github } });
  };
  const broadcast = () => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      const msg = snapshot();
      for (const c of clients) if (c.readyState === 1) c.send(msg);
    }, 250);
  };

  const dedupe = new Deduper();
  const ingest = (ev: OfficeEvent) => {
    if (!ev.demo && dedupe.isDuplicate(ev)) return;
    applyEvent(ev.demo ? demo : live, ev);
    void store.save(ev);
    broadcast();
  };
  const sim = new DemoSimulator(ingest);

  // ---- GitHub polling (real data shown in both modes)
  let titlesLoaded = false;
  const poll = async () => {
    if (!o.repo) return;
    const gh = await fetchGithub(o.repo, o.githubToken);
    if (!titlesLoaded && gh.tickets.length) {
      // First ticket titles: rebuild the live state from history so feed sentences carry titles too.
      titlesLoaded = true;
      const fresh = createState(false);
      fresh.spend.budget = o.budget ?? null;
      setTitles(fresh, gh.tickets);
      for (const ev of await store.recent()) applyEvent(fresh, ev);
      tick(fresh);
      Object.assign(live, fresh);
    }
    live.github = gh;
    demo.github = gh;
    setTitles(live, gh.tickets);
    setTitles(demo, gh.tickets);
    broadcast();
  };
  const ticker = setInterval(() => {
    if (tick(live) || tick(demo)) broadcast();
  }, 5000);
  const poller = o.pollMs ? setInterval(() => void poll(), o.pollMs) : undefined;
  if (o.pollMs) void poll();
  app.addHook('onClose', async () => {
    clearInterval(ticker);
    if (poller) clearInterval(poller);
    sim.stop();
    await store.close();
  });

  // ---- auth: ?token= sets a cookie; API/WS/static need the cookie; /ingest needs the header
  const authed = (req: FastifyRequest) =>
    safeEq(req.cookies.office_token, o.token) ||
    safeEq((req.query as Record<string, string>)?.token, o.token);
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (path === '/healthz') return;
    if (path === '/ingest') {
      if (!safeEq(req.headers['x-office-token'] as string | undefined, o.token))
        return reply.code(401).send({ error: 'unauthorized' });
      return;
    }
    const q = (req.query as Record<string, string>)?.token;
    if (path === '/' && safeEq(q, o.token)) {
      reply.setCookie('office_token', o.token, {
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
        maxAge: 60 * 60 * 24 * 30,
      });
      return reply.redirect('/');
    }
    if (!authed(req))
      return reply
        .code(401)
        .type('text/html')
        .send('<h1>401</h1><p>Open the office with <code>/?token=&lt;OFFICE_TOKEN&gt;</code>.</p>');
  });

  app.get('/healthz', async () => ({ ok: true, db: store.ok, demo: demoOn, github: live.github.ok }));

  app.post('/ingest', async (req, reply) => {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') return reply.code(400).send({ error: 'json body required' });
    ingest(
      fromHook(body, {
        role: req.headers['x-raah-role'] as string | undefined,
        branch: req.headers['x-raah-branch'] as string | undefined,
      }),
    );
    return { ok: true };
  });

  app.get('/api/state', async (_req, reply) => reply.type('application/json').send(snapshot()));
  app.post('/api/demo', async (req) => {
    const on = !!(req.body as { on?: boolean } | undefined)?.on;
    demoOn = on;
    if (on) sim.start();
    else sim.stop();
    broadcast();
    return { demo: demoOn };
  });

  app.register(async (scope) => {
    scope.get('/ws', { websocket: true }, (socket) => {
      clients.add(socket);
      socket.send(snapshot());
      socket.on('close', () => clients.delete(socket));
    });
  });

  await app.register(fstatic, { root: o.publicDir ?? join(here, '..', 'public'), index: ['index.html'] });

  return { app, state: current, ingest };
}

// ---- entry point
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const env = process.env;
  const { app } = await buildApp({
    token: env.OFFICE_TOKEN ?? '',
    databaseUrl: env.DATABASE_URL,
    repo: env.OFFICE_GITHUB_REPO ?? 'saurabhwebdev/raah',
    githubToken: loadToken(env),
    pollMs: Number(env.OFFICE_POLL_MS ?? 45000),
    budget: env.OFFICE_BUDGET_INR ? Number(env.OFFICE_BUDGET_INR) : null,
    logger: true,
  });
  await app.listen({ host: env.HOST ?? '0.0.0.0', port: Number(env.PORT ?? 4300) });
}
