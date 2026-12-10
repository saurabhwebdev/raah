import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';

const TOKEN = 'test-token-0123456789abcdef';
let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function make() {
  const built = await buildApp({ token: TOKEN });
  close = () => built.app.close();
  return built;
}

describe('event server', () => {
  it('refuses to start without a strong token', async () => {
    await expect(buildApp({ token: 'short' })).rejects.toThrow(/OFFICE_TOKEN/);
  });
  it('rejects ingest without the token header', async () => {
    const { app } = await make();
    const r = await app.inject({
      method: 'POST',
      url: '/ingest',
      payload: { hook_event_name: 'SessionStart' },
    });
    expect(r.statusCode).toBe(401);
  });
  it('ingests a hook payload and updates the agent', async () => {
    const { app, state } = await make();
    const r = await app.inject({
      method: 'POST',
      url: '/ingest',
      headers: { 'x-office-token': TOKEN, 'x-raah-branch': 'feat/F-01-repo' },
      payload: {
        hook_event_name: 'PreToolUse',
        agent_type: 'devops',
        tool_name: 'Edit',
        tool_input: { file_path: 'ci.yml' },
      },
    });
    expect(r.statusCode).toBe(200);
    const a = state().agents['devops'];
    expect(a.status).toBe('working');
    expect(a.ticket).toBe('F-01');
  });
  it('protects the page and API, and sets a cookie from ?token=', async () => {
    const { app } = await make();
    expect((await app.inject({ url: '/api/state' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/' })).statusCode).toBe(401);
    const login = await app.inject({ url: `/?token=${TOKEN}` });
    expect(login.statusCode).toBe(302);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const st = await app.inject({ url: '/api/state', headers: { cookie } });
    expect(st.statusCode).toBe(200);
    expect(JSON.parse(st.body).roster).toHaveLength(21);
    expect((await app.inject({ url: '/healthz' })).statusCode).toBe(200);
  });
  it('switches demo mode on and off, demo events stay separate', async () => {
    const { app, state } = await make();
    const on = await app.inject({ method: 'POST', url: `/api/demo?token=${TOKEN}`, payload: { on: true } });
    expect(JSON.parse(on.body).demo).toBe(true);
    expect(state().demo).toBe(true);
    await app.inject({ method: 'POST', url: `/api/demo?token=${TOKEN}`, payload: { on: false } });
    expect(state().demo).toBe(false);
    expect(Object.values(state().agents).every((a) => a.actions.length === 0)).toBe(true);
  });
});
