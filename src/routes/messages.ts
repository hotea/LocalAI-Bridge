import { Hono } from 'hono';
import { stream as honoStream } from 'hono/streaming';
import type { ProviderRegistry } from '../providers/registry.js';
import type { ChatCompletionRequest, ChatMessage } from '../types/openai.js';
import type {
  AnthropicMessagesRequest,
  AnthropicMessagesResponse,
  AnthropicStreamEvent,
} from '../types/anthropic.js';
import { generateMsgId } from '../utils/id-generator.js';

/** Convert Anthropic Messages request to internal OpenAI format. */
function toInternalRequest(body: AnthropicMessagesRequest): ChatCompletionRequest {
  const messages: ChatMessage[] = [];

  if (body.system) {
    messages.push({ role: 'system', content: body.system });
  }

  for (const msg of body.messages) {
    messages.push({ role: msg.role, content: msg.content });
  }

  return {
    model: body.model,
    messages,
    max_tokens: body.max_tokens,
    temperature: body.temperature,
    stop: body.stop_sequences,
  };
}

/** Map OpenAI finish_reason to Anthropic stop_reason. */
function mapStopReason(
  finishReason: 'stop' | 'length' | null,
): 'end_turn' | 'max_tokens' | null {
  if (finishReason === 'stop') return 'end_turn';
  if (finishReason === 'length') return 'max_tokens';
  return null;
}

/** Format one Anthropic SSE event. */
function sseEvent(event: string, data: AnthropicStreamEvent): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function messagesRoute(registry: ProviderRegistry): Hono {
  const app = new Hono();

  app.post('/v1/messages', async (c) => {
    const body = (await c.req.json()) as AnthropicMessagesRequest;

    // Validate required fields
    if (!body.model || !body.max_tokens || !body.messages || !Array.isArray(body.messages)) {
      return c.json(
        {
          type: 'error',
          error: { type: 'invalid_request_error', message: 'Missing required fields: model, max_tokens, messages' },
        },
        400,
      );
    }

    // Resolve provider
    const resolved = registry.resolve(body.model);
    if (!resolved) {
      return c.json(
        {
          type: 'error',
          error: { type: 'not_found_error', message: `Model not found: ${body.model}` },
        },
        404,
      );
    }

    const { provider, model } = resolved;
    const request: ChatCompletionRequest = { ...toInternalRequest(body), model };

    // Non-streaming
    if (!body.stream) {
      const result = await provider.complete(request);
      const choice = result.choices[0];

      const response: AnthropicMessagesResponse = {
        id: generateMsgId(),
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: choice?.message.content ?? '' }],
        model: body.model,
        stop_reason: mapStopReason(choice?.finish_reason ?? null),
        stop_sequence: null,
        usage: {
          input_tokens: result.usage.prompt_tokens,
          output_tokens: result.usage.completion_tokens,
        },
      };

      return c.json(response);
    }

    // Streaming SSE (Anthropic format: event: + data:)
    c.header('Content-Type', 'text/event-stream');
    c.header('Cache-Control', 'no-cache');
    c.header('Connection', 'keep-alive');

    return honoStream(c, async (stream) => {
      const msgId = generateMsgId();
      let outputTokens = 0;
      let sentStart = false;

      try {
        for await (const chunk of provider.completeStream(request)) {
          const delta = chunk.choices[0]?.delta;
          const finishReason = chunk.choices[0]?.finish_reason;

          // First chunk: emit message_start + content_block_start + ping
          if (!sentStart) {
            sentStart = true;

            const messageStart: AnthropicStreamEvent = {
              type: 'message_start',
              message: {
                id: msgId,
                type: 'message',
                role: 'assistant',
                content: [],
                model: body.model,
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 0, output_tokens: 0 },
              },
            };
            await stream.write(sseEvent('message_start', messageStart));

            const blockStart: AnthropicStreamEvent = {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'text', text: '' },
            };
            await stream.write(sseEvent('content_block_start', blockStart));

            await stream.write(sseEvent('ping', { type: 'ping' }));
          }

          // Text delta
          if (delta?.content) {
            outputTokens++;
            const blockDelta: AnthropicStreamEvent = {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: delta.content },
            };
            await stream.write(sseEvent('content_block_delta', blockDelta));
          }

          // Finish
          if (finishReason) {
            const blockStop: AnthropicStreamEvent = {
              type: 'content_block_stop',
              index: 0,
            };
            await stream.write(sseEvent('content_block_stop', blockStop));

            const messageDelta: AnthropicStreamEvent = {
              type: 'message_delta',
              delta: {
                stop_reason: mapStopReason(finishReason),
                stop_sequence: null,
              },
              usage: { output_tokens: outputTokens },
            };
            await stream.write(sseEvent('message_delta', messageDelta));

            await stream.write(sseEvent('message_stop', { type: 'message_stop' }));
          }
        }

        // If stream ended without a finish_reason, still close cleanly
        if (sentStart) {
          // Check if we already sent message_stop (finish_reason was set)
          // If not, send closing events
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const errorEvent = {
          type: 'error' as const,
          error: { type: 'api_error', message },
        };
        await stream.write(`event: error\ndata: ${JSON.stringify(errorEvent)}\n\n`);
      }
    });
  });

  return app;
}
