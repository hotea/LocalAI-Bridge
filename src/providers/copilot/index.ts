import type { Provider } from '../../types/provider.js';
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ModelInfo,
} from '../../types/openai.js';
import type { CopilotProviderConfig } from '../../config.js';
import { scanCopilotCredentials } from './credential-scanner.js';
import { CopilotTokenManager } from './token-manager.js';

const EDITOR_VERSION = 'vscode/1.104.1';

export class CopilotProvider implements Provider {
  readonly name = 'copilot';
  private config: CopilotProviderConfig;
  private tokenManager: CopilotTokenManager | null = null;
  private cachedModels: ModelInfo[] | null = null;
  private modelsCacheExpiry = 0;

  constructor(config: CopilotProviderConfig) {
    this.config = config;
  }

  /** Try to discover credentials and initialise the token manager. */
  init(): { ok: boolean; message: string } {
    // If user provided an explicit token in config
    if (this.config.oauthToken) {
      this.tokenManager = new CopilotTokenManager(this.config.oauthToken);
      return { ok: true, message: 'Using configured OAuth token' };
    }

    // Auto-scan
    const cred = scanCopilotCredentials();
    if (!cred) {
      return { ok: false, message: 'No Copilot credentials found in ~/.config/github-copilot/' };
    }

    this.tokenManager = new CopilotTokenManager(cred.oauthToken);
    return { ok: true, message: `Credentials found (user: ${cred.user ?? 'unknown'}, source: ${cred.source})` };
  }

  async healthCheck(): Promise<{ ok: boolean; message: string }> {
    if (!this.tokenManager) {
      return { ok: false, message: 'No Copilot credentials available' };
    }

    try {
      const session = await this.tokenManager.getSessionToken();
      return { ok: true, message: `Session token obtained, API: ${session.endpoints.api}` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, message: msg };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const now = Date.now();
    // Cache for 5 minutes
    if (this.cachedModels && now < this.modelsCacheExpiry) {
      return this.cachedModels;
    }

    try {
      const models = await this.fetchRemoteModels();
      this.cachedModels = models;
      this.modelsCacheExpiry = now + 5 * 60 * 1000;
      return models;
    } catch (err) {
      console.warn('[copilot] Failed to fetch remote models, using config fallback:', err instanceof Error ? err.message : err);
      // Fall back to static config
      if (this.cachedModels) return this.cachedModels;
      const created = Math.floor(now / 1000);
      return this.config.models.map((m) => ({
        id: `copilot:${m.id}`,
        object: 'model' as const,
        created,
        owned_by: 'copilot',
      }));
    }
  }

  private async fetchRemoteModels(): Promise<ModelInfo[]> {
    const session = await this.getSession();
    const res = await fetch(`${session.endpoints.api}/models`, {
      headers: this.buildHeaders(session.token),
    });

    if (!res.ok) {
      throw new Error(`GET /models failed (${res.status})`);
    }

    const data = (await res.json()) as { data?: Array<{ id: string; created?: number; owned_by?: string }> };
    if (!data.data || !Array.isArray(data.data)) {
      throw new Error('Unexpected models response format');
    }

    return data.data.map((m) => ({
      id: `copilot:${m.id}`,
      object: 'model' as const,
      created: m.created ?? Math.floor(Date.now() / 1000),
      owned_by: 'copilot',
    }));
  }

  async complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse> {
    const session = await this.getSession();
    const model = this.resolveModel(request.model);

    const res = await fetch(`${session.endpoints.api}/chat/completions`, {
      method: 'POST',
      signal,
      headers: this.buildHeaders(session.token),
      body: JSON.stringify({
        model,
        messages: request.messages,
        stream: false,
        temperature: request.temperature ?? 0.1,
        max_tokens: request.max_tokens,
        ...(request.stop ? { stop: request.stop } : {}),
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Copilot API error (${res.status}): ${body}`);
    }

    return (await res.json()) as ChatCompletionResponse;
  }

  async *completeStream(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatCompletionChunk, void, unknown> {
    const session = await this.getSession();
    const model = this.resolveModel(request.model);

    const res = await fetch(`${session.endpoints.api}/chat/completions`, {
      method: 'POST',
      signal,
      headers: this.buildHeaders(session.token),
      body: JSON.stringify({
        model,
        messages: request.messages,
        stream: true,
        temperature: request.temperature ?? 0.1,
        max_tokens: request.max_tokens,
        ...(request.stop ? { stop: request.stop } : {}),
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Copilot API error (${res.status}): ${body}`);
    }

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

          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6);
          if (data === '[DONE]') return;

          try {
            yield JSON.parse(data) as ChatCompletionChunk;
          } catch {
            // skip malformed lines
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private async getSession() {
    if (!this.tokenManager) throw new Error('Copilot provider not initialised');
    return this.tokenManager.getSessionToken();
  }

  private buildHeaders(sessionToken: string): Record<string, string> {
    return {
      Authorization: `Bearer ${sessionToken}`,
      'Content-Type': 'application/json',
      'Editor-Version': EDITOR_VERSION,
      'User-Agent': `LocalAI-Bridge ${EDITOR_VERSION}`,
    };
  }

  private resolveModel(requestModel: string): string {
    let model = requestModel;
    if (model.startsWith('copilot:')) {
      model = model.slice('copilot:'.length);
    }
    // Pass through any model name — the remote API will validate it
    return model || this.config.defaultModel;
  }
}
