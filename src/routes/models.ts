import { Hono } from 'hono';
import type { ProviderRegistry } from '../providers/registry.js';
import type { ModelListResponse } from '../types/openai.js';

export function modelsRoute(registry: ProviderRegistry): Hono {
  const app = new Hono();

  app.get('/v1/models', async (c) => {
    const response: ModelListResponse = {
      object: 'list',
      data: await registry.listAllModels(),
    };
    return c.json(response);
  });

  return app;
}
