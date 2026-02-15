import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import type { ProviderRegistry } from './providers/registry.js';
import { localOnly } from './middleware/local-only.js';
import { errorHandler } from './middleware/error-handler.js';
import { requestLogger } from './middleware/request-logger.js';
import { healthRoute } from './routes/health.js';
import { modelsRoute } from './routes/models.js';
import { chatCompletionsRoute } from './routes/chat-completions.js';
import { messagesRoute } from './routes/messages.js';
import { configRoute } from './routes/config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');

const GOOGLE_CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = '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';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_SCOPES = 'openid email profile https://www.googleapis.com/auth/cloud-platform';

// Track OAuth state tokens to prevent CSRF
const pendingOAuthStates = new Set<string>();

export function createApp(registry: ProviderRegistry): Hono {
  const app = new Hono();

  // Error handler
  app.onError(errorHandler);

  // Middleware
  app.use('*', localOnly);
  app.use('*', requestLogger);

  // Routes
  app.route('/', healthRoute(registry));
  app.route('/', modelsRoute(registry));
  app.route('/', chatCompletionsRoute(registry));
  app.route('/', messagesRoute(registry));
  app.route('/', configRoute());

  // ── UI routes ──────────────────────────────────────────

  // Serve the configuration UI
  app.get('/', (c) => {
    try {
      const htmlPath = resolve(__dirname, 'ui/index.html');
      const html = readFileSync(htmlPath, 'utf-8');
      return c.html(html);
    } catch (err) {
      console.error('[UI] Failed to load index.html:', err);
      console.error('[UI] __dirname:', __dirname);
      console.error('[UI] Attempted path:', resolve(__dirname, 'ui/index.html'));
      return c.text('UI not found. Server may need to be restarted.', 404);
    }
  });

  app.get('/ui', (c) => {
    return c.redirect('/');
  });

  // ── Antigravity OAuth routes ──────────────────────────

  app.post('/auth/antigravity/login', (c) => {
    const state = randomBytes(16).toString('hex');
    pendingOAuthStates.add(state);

    const redirectUri = new URL(c.req.url);
    redirectUri.pathname = '/auth/antigravity/callback';
    redirectUri.search = '';

    const authUrl = new URL(GOOGLE_AUTH_URL);
    authUrl.searchParams.set('client_id', GOOGLE_CLIENT_ID);
    authUrl.searchParams.set('redirect_uri', redirectUri.toString());
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', GOOGLE_SCOPES);
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('state', state);

    return c.json({ url: authUrl.toString(), state });
  });

  app.get('/auth/antigravity/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');

    if (!code || !state || !pendingOAuthStates.has(state)) {
      return c.json({ error: 'Invalid or expired OAuth state' }, 400);
    }
    pendingOAuthStates.delete(state);

    const redirectUri = new URL(c.req.url);
    redirectUri.search = '';

    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri.toString(),
        grant_type: 'authorization_code',
      }),
    });

    if (!tokenRes.ok) {
      const body = await tokenRes.text();
      return c.json({ error: 'Token exchange failed', details: body }, 500);
    }

    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };

    if (!tokens.refresh_token) {
      return c.json({ error: 'No refresh token received. Make sure to use prompt=consent and access_type=offline.' }, 500);
    }

    // Save refresh token to config.json
    const configPath = resolve(PROJECT_ROOT, 'config.json');
    let userConfig: Record<string, unknown> = {};
    if (existsSync(configPath)) {
      userConfig = JSON.parse(readFileSync(configPath, 'utf-8'));
    }

    const providers = (userConfig.providers ?? {}) as Record<string, unknown>;
    const antigravity = (providers.antigravity ?? {}) as Record<string, unknown>;
    antigravity.refreshToken = tokens.refresh_token;
    providers.antigravity = antigravity;
    userConfig.providers = providers;

    writeFileSync(configPath, JSON.stringify(userConfig, null, 2) + '\n');

    return c.json({
      ok: true,
      message: 'Refresh token saved to config.json. Restart the server to activate the Antigravity provider.',
    });
  });

  return app;
}
