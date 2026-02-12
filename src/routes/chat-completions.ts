import { Hono } from 'hono';
import { stream as honoStream } from 'hono/streaming';
import type { ProviderRegistry } from '../providers/registry.js';
import type { ChatCompletionRequest } from '../types/openai.js';

export function chatCompletionsRoute(registry: ProviderRegistry): Hono {
  const app = new Hono();

  app.post('/v1/chat/completions', async (c) => {
    const body = (await c.req.json()) as ChatCompletionRequest;

    // Validate required fields
    if (!body.model || !body.messages || !Array.isArray(body.messages)) {
      return c.json(
        { error: { message: 'Missing required fields: model, messages', type: 'invalid_request_error', code: 400 } },
        400,
      );
    }

    // Resolve provider
    const resolved = registry.resolve(body.model);
    if (!resolved) {
      return c.json(
        { error: { message: `Model not found: ${body.model}`, type: 'invalid_request_error', code: 404 } },
        404,
      );
    }

    const { provider, model } = resolved;
    const request: ChatCompletionRequest = { ...body, model };

    // Non-streaming
    if (!body.stream) {
      const response = await provider.complete(request);
      return c.json(response);
    }

    // Streaming SSE
    c.header('Content-Type', 'text/event-stream');
    c.header('Cache-Control', 'no-cache');
    c.header('Connection', 'keep-alive');

    return honoStream(c, async (stream) => {
      try {
        for await (const chunk of provider.completeStream(request)) {
          await stream.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        await stream.write('data: [DONE]\n\n');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const errorChunk = {
          error: { message, type: 'server_error', code: 500 },
        };
        await stream.write(`data: ${JSON.stringify(errorChunk)}\n\n`);
      }
    });
  });

  return app;
}
