import type { Provider } from '../../types/provider.js';
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ModelInfo,
} from '../../types/openai.js';
import type { AntigravityProviderConfig } from '../../config.js';
import { AntigravityTokenManager } from './token-manager.js';
import { scanAntigravityCredentials } from './credential-scanner.js';
import { buildRequest } from './message-converter.js';
import { generateId } from '../../utils/id-generator.js';

// Multiple base URLs for fallback (same as anti-api)
const BASE_URLS = [
  'https://daily-cloudcode-pa.googleapis.com',
  'https://daily-cloudcode-pa.sandbox.googleapis.com',
  'https://cloudcode-pa.googleapis.com',
];
const STREAM_ENDPOINT = '/v1internal:streamGenerateContent';

// gRPC method path — the language server uses native gRPC which may have separate quota
const GRPC_METHOD_PATH = '/google.internal.cloud.code.v1internal.PredictionService/GenerateContent';

const MAX_429_RETRIES = 2;
const RETRY_DELAY_MS = 2000;

export class AntigravityProvider implements Provider {
  readonly name = 'antigravity';
  private config: AntigravityProviderConfig;
  private tokenManager: AntigravityTokenManager | null = null;

  constructor(config: AntigravityProviderConfig) {
    this.config = config;
  }

  /** Try to discover credentials and initialise the token manager. */
  init(): { ok: boolean; message: string } {
    // 1. Use explicit refresh token from config if provided
    if (this.config.refreshToken) {
      this.tokenManager = new AntigravityTokenManager({ refreshToken: this.config.refreshToken });
      return { ok: true, message: 'Using configured refresh token' };
    }

    // 2. Auto-scan local Antigravity IDE credentials
    const cred = scanAntigravityCredentials(true);
    if (cred) {
      if (cred.refreshToken) {
        this.tokenManager = new AntigravityTokenManager({ refreshToken: cred.refreshToken });
        return { ok: true, message: `Credentials found (refresh token from ${cred.source})` };
      } else if (cred.accessToken) {
        // Pass vscdbPath so token manager re-reads fresh token on each request
        this.tokenManager = new AntigravityTokenManager({ vscdbPath: cred.source });
        return { ok: true, message: `Credentials found (live VscDB from ${cred.source})` };
      }
    }

    return { ok: false, message: 'No Antigravity credentials found (install Antigravity IDE or set providers.antigravity.refreshToken in config.json)' };
  }

  async healthCheck(): Promise<{ ok: boolean; message: string }> {
    if (!this.tokenManager) {
      return { ok: false, message: 'No Antigravity credentials available' };
    }

    try {
      const accessToken = await this.tokenManager.getAccessToken();
      const projectId = await this.tokenManager.getProjectId();
      return { ok: true, message: `Authenticated, project: ${projectId}, token length: ${accessToken.length}` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, message: msg };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const created = Math.floor(Date.now() / 1000);
    return this.config.models.map((m) => ({
      id: `antigravity:${m.id}`,
      object: 'model' as const,
      created,
      owned_by: 'antigravity',
    }));
  }

  async complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse> {
    const id = generateId();
    let fullText = '';
    let promptTokens = 0;
    let completionTokens = 0;

    for await (const event of this.callApi(request, signal)) {
      if (event.type === 'text') {
        fullText += event.content;
      } else if (event.type === 'metadata') {
        promptTokens = event.promptTokens;
        completionTokens = event.completionTokens;
      }
    }

    const model = this.resolveModel(request.model);
    return {
      id,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: `antigravity:${model}`,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: fullText },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    };
  }

  async *completeStream(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatCompletionChunk, void, unknown> {
    const id = generateId();
    const created = Math.floor(Date.now() / 1000);
    const model = `antigravity:${this.resolveModel(request.model)}`;
    let sentRole = false;

    for await (const event of this.callApi(request, signal)) {
      if (event.type === 'text') {
        if (!sentRole) {
          sentRole = true;
          yield {
            id, object: 'chat.completion.chunk', created, model,
            choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
          };
        }

        yield {
          id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { content: event.content }, finish_reason: null }],
        };
      }
    }

    // Final chunk
    yield {
      id, object: 'chat.completion.chunk', created, model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    };
  }

  // ── Internal ───────────────────────────────────────────

  private async *callApi(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<AntigravityEvent, void, unknown> {
    if (!this.tokenManager) {
      throw new Error(
        'Antigravity credentials not found. Please install Antigravity IDE locally, ' +
        'or set providers.antigravity.refreshToken in config.json, ' +
        'or use the OAuth flow: POST /auth/antigravity/login'
      );
    }

    // Strategy: try gRPC-Web path first (language server uses native gRPC,
    // may have separate quota from REST), then fall back to REST endpoint
    try {
      yield* this.callGrpcWeb(request, signal);
      return;
    } catch (err) {
      console.warn(
        '[antigravity] gRPC-Web failed, falling back to REST streamGenerateContent:',
        err instanceof Error ? err.message : err,
      );
    }

    yield* this.callStreamGenerate(request, signal);
  }

  /** Call using gRPC-Web path (same method the language server uses via native gRPC). */
  private async *callGrpcWeb(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<AntigravityEvent, void, unknown> {
    const accessToken = await this.tokenManager!.getAccessToken();
    const projectId = await this.tokenManager!.getProjectId();
    const model = this.resolveModel(request.model);

    const body = buildRequest(model, request.messages, projectId, request.max_tokens);
    const bodyStr = JSON.stringify(body);

    let lastError: Error | null = null;

    for (const baseUrl of BASE_URLS) {
      // Try gRPC method path with different content types
      for (const { contentType, accept, suffix } of [
        // gRPC-Web JSON (envelope framing)
        { contentType: 'application/grpc-web+json', accept: 'application/grpc-web+json', suffix: '' },
        // Plain JSON to gRPC path (some Google APIs support this)
        { contentType: 'application/json', accept: 'text/event-stream', suffix: '?alt=sse' },
        // Connect protocol
        { contentType: 'application/json', accept: 'application/json', suffix: '' },
      ]) {
        const url = `${baseUrl}${GRPC_METHOD_PATH}${suffix}`;
        let res: Response;

        try {
          let reqBody: BodyInit = bodyStr;

          // For gRPC-Web, wrap body in envelope frame
          if (contentType.includes('grpc-web')) {
            const jsonBytes = new TextEncoder().encode(bodyStr);
            const frame = new Uint8Array(5 + jsonBytes.length);
            frame[0] = 0x00; // data frame
            frame[1] = (jsonBytes.length >> 24) & 0xff;
            frame[2] = (jsonBytes.length >> 16) & 0xff;
            frame[3] = (jsonBytes.length >> 8) & 0xff;
            frame[4] = jsonBytes.length & 0xff;
            frame.set(jsonBytes, 5);
            reqBody = frame.buffer as ArrayBuffer;
          }

          res = await fetch(url, {
            method: 'POST',
            signal,
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': contentType,
              'Accept': accept,
              'User-Agent': 'antigravity/1.15.8 macos/arm64',
              'x-goog-api-client': 'gl-go/1.23.0 grpc-go/1.80.0-dev',
            },
            body: reqBody,
          });
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          continue;
        }

        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          lastError = new Error(`gRPC-Web error (${res.status}) from ${url}: ${errBody}`);
          continue;
        }

        // Detect response format and parse accordingly
        const resContentType = res.headers.get('content-type') ?? '';

        if (resContentType.includes('text/event-stream')) {
          yield* this.parseSseStream(res);
          return;
        } else if (resContentType.includes('grpc-web') || resContentType.includes('connect+')) {
          yield* this.parseConnectStream(res);
          return;
        } else if (resContentType.includes('application/json')) {
          yield* this.parseJsonResponse(res);
          return;
        } else {
          // Try SSE parsing as default
          yield* this.parseSseStream(res);
          return;
        }
      }
    }

    throw lastError ?? new Error('gRPC-Web failed on all endpoints');
  }

  /** Call using streamGenerateContent endpoint (fallback). */
  private async *callStreamGenerate(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<AntigravityEvent, void, unknown> {
    const accessToken = await this.tokenManager!.getAccessToken();
    const projectId = await this.tokenManager!.getProjectId();
    const model = this.resolveModel(request.model);

    const body = buildRequest(model, request.messages, projectId, request.max_tokens);
    const bodyStr = JSON.stringify(body);

    let lastError: Error | null = null;
    let retryCount = 0;

    while (retryCount <= MAX_429_RETRIES) {
      for (const baseUrl of BASE_URLS) {
        const url = `${baseUrl}${STREAM_ENDPOINT}?alt=sse`;

        let res: Response;
        try {
          res = await fetch(url, {
            method: 'POST',
            signal,
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream',
              'User-Agent': 'antigravity/1.15.8 macos/arm64',
              'x-goog-api-client': 'gl-go/1.23.0 grpc-go/1.80.0-dev',
            },
            body: bodyStr,
          });
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          continue;
        }

        if (res.status === 408 || res.status === 404 || res.status >= 500) {
          lastError = new Error(`Antigravity API error (${res.status}) from ${baseUrl}`);
          continue;
        }

        if (res.status === 429) {
          const errBody = await res.text();
          lastError = new Error(`Antigravity API error (429): ${errBody}`);
          break;
        }

        if (!res.ok) {
          const errBody = await res.text();
          throw new Error(`Antigravity API error (${res.status}): ${errBody}`);
        }

        yield* this.parseSseStream(res);
        return;
      }

      retryCount++;
      if (retryCount <= MAX_429_RETRIES && lastError?.message.includes('429')) {
        console.warn(`[antigravity] 429 received, retrying (${retryCount}/${MAX_429_RETRIES}) after ${RETRY_DELAY_MS}ms...`);
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        continue;
      }
      break;
    }

    throw lastError ?? new Error('Antigravity API call failed on all endpoints');
  }

  private async *parseSseStream(
    res: Response,
  ): AsyncGenerator<AntigravityEvent, void, unknown> {
    const reader = res.body?.getReader();
    if (!reader) throw new Error('No response body');

    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        let newlineIdx: number;
        while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);

          if (!line.startsWith('data:')) continue;
          let data = line.slice(5);
          if (data.startsWith(' ')) data = data.slice(1);
          if (data === '[DONE]') return;

          yield* this.extractEvents(data);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /** Parse Connect-RPC binary-envelope server-streaming response. */
  private async *parseConnectStream(
    res: Response,
  ): AsyncGenerator<AntigravityEvent, void, unknown> {
    const reader = res.body?.getReader();
    if (!reader) throw new Error('No response body');

    let buffer = new Uint8Array(0);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        // Append new data to buffer
        const newBuf = new Uint8Array(buffer.length + value.length);
        newBuf.set(buffer);
        newBuf.set(value, buffer.length);
        buffer = newBuf;

        // Parse envelopes: [flags:1][length:4][message:N]
        while (buffer.length >= 5) {
          const flags = buffer[0];
          const length = (buffer[1] << 24) | (buffer[2] << 16) | (buffer[3] << 8) | buffer[4];

          if (buffer.length < 5 + length) break; // incomplete message

          const messageBytes = buffer.slice(5, 5 + length);
          buffer = buffer.slice(5 + length);

          // flags & 0x02 = end-of-stream trailer
          if (flags & 0x02) return;

          const text = new TextDecoder().decode(messageBytes);
          yield* this.extractEvents(text);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  /** Parse a single JSON response (unary RPC). */
  private async *parseJsonResponse(
    res: Response,
  ): AsyncGenerator<AntigravityEvent, void, unknown> {
    const text = await res.text();
    yield* this.extractEvents(text);
  }

  /** Extract AntigravityEvents from a JSON string (shared by all parsers). */
  private *extractEvents(jsonText: string): Generator<AntigravityEvent, void, unknown> {
    try {
      const parsed = JSON.parse(jsonText) as GeminiResponse;
      const candidates = parsed.response?.candidates;
      if (candidates && candidates.length > 0) {
        const parts = candidates[0].content?.parts;
        if (parts) {
          for (const part of parts) {
            if (part.text) {
              yield { type: 'text', content: part.text };
            }
          }
        }
      }

      const usage = parsed.response?.usageMetadata;
      if (usage) {
        yield {
          type: 'metadata',
          promptTokens: usage.promptTokenCount ?? 0,
          completionTokens: usage.candidatesTokenCount ?? 0,
        };
      }
    } catch {
      // skip malformed JSON
    }
  }

  private resolveModel(requestModel: string): string {
    let model = requestModel;
    if (model.startsWith('antigravity:')) {
      model = model.slice('antigravity:'.length);
    }
    return model || this.config.defaultModel;
  }
}

type AntigravityEvent =
  | { type: 'text'; content: string }
  | { type: 'metadata'; promptTokens: number; completionTokens: number };

interface GeminiResponse {
  response?: {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>;
      };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
    };
  };
}
