import { Hono } from 'hono';
import type { ProviderRegistry } from '../providers/registry.js';

export function healthRoute(registry: ProviderRegistry): Hono {
  const app = new Hono();

  app.get('/health', async (c) => {
    const results: Record<string, { ok: boolean; message: string }> = {};
    for (const provider of registry.allProviders()) {
      results[provider.name] = await provider.healthCheck();
    }

    const allOk = Object.values(results).every((r) => r.ok);
    return c.json({ status: allOk ? 'ok' : 'degraded', providers: results }, allOk ? 200 : 503);
  });

  return app;
}
