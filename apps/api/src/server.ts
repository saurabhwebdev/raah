import { createServer } from 'node:http';
import { createApp } from './app';
import { createApi } from './api';
import { createProbes } from './probes';
import { ConsoleSmsProvider, type SmsProvider } from '@raah/domain';

const port = Number(process.env.PORT ?? 3010);
const health = createApp(createProbes());
const env = process.env;

function baseUrl(): string {
  if (env.API_BASE_URL) return env.API_BASE_URL;
  if (env.NODE_ENV === 'production') throw new Error('API_BASE_URL (https) is required in production');
  return `http://127.0.0.1:${port}`;
}

// Real SMS provider plugs in here behind SmsProvider (build pack 06). Fail closed outside development.
function smsProvider(): SmsProvider {
  const dev = new ConsoleSmsProvider();
  return {
    send: async (to, body) => {
      if (env.NODE_ENV !== 'development') throw new Error('no SMS provider configured');
      return dev.send(to, body);
    },
  };
}

// Auth + REST API need a raah_app login (APP_DATABASE_URL), a raah_auth login (AUTH_DATABASE_URL) and a secret;
// without them only /health is served.
const api =
  env.APP_DATABASE_URL && env.AUTH_DATABASE_URL && env.BETTER_AUTH_SECRET
    ? createApi({
        databaseUrl: env.APP_DATABASE_URL,
        authDatabaseUrl: env.AUTH_DATABASE_URL,
        secret: env.BETTER_AUTH_SECRET,
        baseUrl: baseUrl(),
        // Mail goes behind a provider interface later (build pack 06); until then OTPs are only printed in dev.
        sendEmailOtp: async ({ email, otp }) => {
          // Fail closed: codes are only ever logged in an explicit development environment.
          if (env.NODE_ENV !== 'development') throw new Error('no email provider configured');
          console.log(`[dev] sign-in code for ${email}: ${otp}`);
        },
        // Real SMS provider plugs in here behind SmsProvider (build pack 06). Fail closed outside development.
        smsProvider: smsProvider(),
      })
    : null;

createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  const target = api && path.startsWith('/api/') ? api.handler : health;
  void target(req, res);
}).listen(port, '127.0.0.1', () => console.log(`api listening on 127.0.0.1:${port}`));
