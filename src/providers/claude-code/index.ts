import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Provider } from '../../types/provider.js';
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ModelInfo,
} from '../../types/openai.js';
import type { ClaudeCodeProviderConfig } from '../../config.js';
import type { ResultLine, StreamEventLine } from '../../types/claude-cli.js';
import { generateId } from '../../utils/id-generator.js';
import { mapMessages } from './message-mapper.js';
import { spawnClaude } from './process-manager.js';
import { parseStream } from './stream-parser.js';

const execFileAsync = promisify(execFile);

export class ClaudeCodeProvider implements Provider {
  readonly name = 'claude-code';
  private config: ClaudeCodeProviderConfig;

  constructor(config: ClaudeCodeProviderConfig) {
    this.config = config;
  }

  async healthCheck(): Promise<{ ok: boolean; message: string }> {
    try {
      const { stdout } = await execFileAsync(this.config.cliBinary, ['--version'], {
        timeout: 10_000,
      });
      return { ok: true, message: `Claude CLI version: ${stdout.trim()}` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, message: `Claude CLI not available: ${msg}` };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const created = Math.floor(Date.now() / 1000);
    return this.config.models.map((m) => ({
      id: `claude-code:${m.id}`,
      object: 'model' as const,
      created,
      owned_by: 'claude-code',
    }));
  }

  async complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse> {
    const mapped = mapMessages(request.messages);
    const model = this.resolveModel(request.model);
    const { stdout, process: child } = spawnClaude(this.config, mapped, {
      model,
      streaming: false,
      signal,
    });

    let resultText = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let resolvedModel = model;

    for await (const line of parseStream(stdout)) {
      if (line.type === 'result') {
        const result = line as ResultLine;
        if (result.result) {
          resultText = result.result;
        }
      } else if (line.type === 'stream_event') {
        const se = line as StreamEventLine;
        if (se.event.type === 'message_start') {
          inputTokens = se.event.message.usage.input_tokens;
          outputTokens = se.event.message.usage.output_tokens;
          resolvedModel = se.event.message.model;
        } else if (se.event.type === 'content_block_delta' && se.event.delta.type === 'text_delta') {
          resultText += se.event.delta.text;
        } else if (se.event.type === 'message_delta') {
          outputTokens = se.event.usage.output_tokens;
        }
      }
    }

    // Wait for process to exit
    await new Promise<void>((resolve, reject) => {
      child.on('close', (code) => {
        if (code !== 0 && resultText.length === 0) {
          reject(new Error(`Claude CLI exited with code ${code}`));
        } else {
          resolve();
        }
      });
      child.on('error', reject);
    });

    return {
      id: generateId(),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: resolvedModel,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: resultText },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: inputTokens,
        completion_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
      },
    };
  }

  async *completeStream(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatCompletionChunk, void, unknown> {
    const mapped = mapMessages(request.messages);
    const model = this.resolveModel(request.model);
    const id = generateId();
    const created = Math.floor(Date.now() / 1000);
    const { stdout } = spawnClaude(this.config, mapped, {
      model,
      streaming: true,
      signal,
    });

    let resolvedModel = model;
    let sentRole = false;

    for await (const line of parseStream(stdout)) {
      if (line.type !== 'stream_event') continue;

      const se = line as StreamEventLine;
      const event = se.event;

      if (event.type === 'message_start') {
        resolvedModel = event.message.model;
      }

      if (event.type === 'content_block_start' && !sentRole) {
        sentRole = true;
        yield {
          id,
          object: 'chat.completion.chunk',
          created,
          model: resolvedModel,
          choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
        };
      }

      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        yield {
          id,
          object: 'chat.completion.chunk',
          created,
          model: resolvedModel,
          choices: [{ index: 0, delta: { content: event.delta.text }, finish_reason: null }],
        };
      }

      if (event.type === 'message_delta') {
        const finish = event.delta.stop_reason === 'end_turn' ? 'stop' : 'stop';
        yield {
          id,
          object: 'chat.completion.chunk',
          created,
          model: resolvedModel,
          choices: [{ index: 0, delta: {}, finish_reason: finish }],
        };
      }
    }
  }

  /** Strip provider prefix if present; fall back to default model. */
  private resolveModel(requestModel: string): string {
    let model = requestModel;
    if (model.startsWith('claude-code:')) {
      model = model.slice('claude-code:'.length);
    }
    // Check if model is in our configured list
    const known = this.config.models.find((m) => m.id === model);
    return known ? known.id : this.config.defaultModel;
  }
}
