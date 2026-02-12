import { randomUUID } from 'node:crypto';
import type { Provider } from '../../types/provider.js';
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ChatMessage,
  ModelInfo,
} from '../../types/openai.js';
import type { KiroProviderConfig } from '../../config.js';
import { scanKiroCredentials, scanKiroProfile } from './credential-scanner.js';
import { KiroTokenManager } from './token-manager.js';
import { parseEventStream } from './event-stream-parser.js';
import { generateId } from '../../utils/id-generator.js';

const KIRO_USER_AGENT = 'aws-sdk-js/1.0.18 ua/2.1 os/macos lang/js md/nodejs#20.16.0 api/codewhispererstreaming#1.0.18 m/E KiroIDE-0.6.18';
const KIRO_X_AMZ_USER_AGENT = 'aws-sdk-js/1.0.18 KiroIDE 0.6.18';

export class KiroProvider implements Provider {
  readonly name = 'kiro';
  private config: KiroProviderConfig;
  private tokenManager: KiroTokenManager | null = null;
  private profileArn: string | null = null;
  private cachedModels: ModelInfo[] | null = null;
  private modelsCacheExpiry = 0;
  private dynamicModelMapping: Record<string, string> = {};

  constructor(config: KiroProviderConfig) {
    this.config = config;
  }

  init(): { ok: boolean; message: string } {
    const cred = scanKiroCredentials();
    if (!cred) {
      return { ok: false, message: 'No Kiro credentials found in ~/.aws/sso/cache/' };
    }

    this.tokenManager = new KiroTokenManager(cred);

    // Discover profile ARN for model listing
    const profile = scanKiroProfile(cred.authMethod);
    if (profile) {
      this.profileArn = profile.arn;
    }

    return { ok: true, message: `Credentials found (method: ${cred.authMethod}, source: ${cred.source})${this.profileArn ? `, profile: ${this.profileArn}` : ''}` };
  }

  async healthCheck(): Promise<{ ok: boolean; message: string }> {
    if (!this.tokenManager) {
      return { ok: false, message: 'No Kiro credentials available' };
    }

    try {
      const token = await this.tokenManager.getAccessToken();
      return { ok: true, message: `Access token valid (region: ${this.tokenManager.region}), token length: ${token.length}` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, message: msg };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const now = Date.now();
    if (this.cachedModels && now < this.modelsCacheExpiry) {
      return this.cachedModels;
    }

    try {
      const models = await this.fetchRemoteModels();
      this.cachedModels = models;
      this.modelsCacheExpiry = now + 5 * 60 * 1000;
      return models;
    } catch (err) {
      console.warn('[kiro] Failed to fetch remote models, using config fallback:', err instanceof Error ? err.message : err);
      if (this.cachedModels) return this.cachedModels;
      const created = Math.floor(now / 1000);
      return this.config.models.map((m) => ({
        id: `kiro:${m.id}`,
        object: 'model' as const,
        created,
        owned_by: 'kiro',
      }));
    }
  }

  async complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse> {
    const id = generateId();
    let fullText = '';
    let outputTokens = 0;
    let inputTokens = 0;

    for await (const chunk of this.callKiroApi(request, signal)) {
      if (chunk.type === 'text') {
        fullText += chunk.content;
      } else if (chunk.type === 'metadata') {
        outputTokens = chunk.outputTokens;
        inputTokens = chunk.inputTokens;
      }
    }

    const model = this.resolveModel(request.model);
    return {
      id,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: `kiro:${model}`,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: fullText },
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
    const id = generateId();
    const created = Math.floor(Date.now() / 1000);
    const model = `kiro:${this.resolveModel(request.model)}`;
    let sentRole = false;

    for await (const event of this.callKiroApi(request, signal)) {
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

    // Final chunk with finish_reason
    yield {
      id, object: 'chat.completion.chunk', created, model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    };
  }

  // ── Internal ───────────────────────────────────────────

  private async fetchRemoteModels(): Promise<ModelInfo[]> {
    if (!this.tokenManager) throw new Error('Kiro provider not initialised');
    if (!this.profileArn) throw new Error('No profile ARN available');

    const accessToken = await this.tokenManager.getAccessToken();
    const region = this.tokenManager.region;

    const params = new URLSearchParams({
      origin: 'AI_EDITOR',
      profileArn: this.profileArn,
    });

    const url = `https://q.${region}.amazonaws.com/ListAvailableModels?${params}`;

    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'User-Agent': KIRO_USER_AGENT.replace('codewhispererstreaming', 'codewhisperer'),
        'X-Amz-User-Agent': KIRO_X_AMZ_USER_AGENT,
      },
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`ListAvailableModels failed (${res.status}): ${body}`);
    }

    const data = (await res.json()) as {
      defaultModel?: KiroRemoteModel;
      models?: KiroRemoteModel[];
    };

    const models = data.models ?? [];
    const created = Math.floor(Date.now() / 1000);

    // Build dynamic model mapping from remote response
    const newMapping: Record<string, string> = {};
    for (const m of models) {
      if (m.modelId) {
        // The modelId from the API can be used directly in chat requests
        newMapping[m.modelId] = m.modelId;
      }
    }
    this.dynamicModelMapping = newMapping;

    console.log(`[kiro] Fetched ${models.length} models from API:`, models.map(m => m.modelId).join(', '));

    return models.map((m) => ({
      id: `kiro:${m.modelId}`,
      object: 'model' as const,
      created,
      owned_by: 'kiro',
    }));
  }

  private async *callKiroApi(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<KiroEvent, void, unknown> {
    if (!this.tokenManager) throw new Error('Kiro provider not initialised');

    const accessToken = await this.tokenManager.getAccessToken();
    const region = this.tokenManager.region;
    const model = this.resolveModel(request.model);
    const kiroModel = this.config.modelMapping[model] ?? this.dynamicModelMapping[model] ?? model;

    const { history, currentContent } = this.buildConversation(request.messages, kiroModel);

    // Build request body — only include fields the API expects.
    // NO inferenceConfig, NO profileArn (unless needed), NO systemPrompt field.
    const body: Record<string, unknown> = {
      conversationState: {
        chatTriggerType: 'MANUAL',
        conversationId: randomUUID(),
        currentMessage: {
          userInputMessage: {
            content: currentContent,
            modelId: kiroModel,
            origin: 'AI_EDITOR',
          },
        },
        ...(history.length > 0 ? { history } : {}),
      },
    };

    const url = `https://codewhisperer.${region}.amazonaws.com/generateAssistantResponse`;

    const res = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: '*/*',
        Authorization: `Bearer ${accessToken}`,
        'X-Amz-Target': 'AmazonCodeWhispererStreamingService.GenerateAssistantResponse',
        'User-Agent': KIRO_USER_AGENT,
        'X-Amz-User-Agent': KIRO_X_AMZ_USER_AGENT,
        'x-amzn-kiro-agent-mode': 'spec',
        'x-amzn-codewhisperer-optout': 'true',
        'Amz-Sdk-Request': 'attempt=1; max=3',
        'Amz-Sdk-Invocation-Id': randomUUID(),
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Kiro API error (${res.status}): ${errBody}`);
    }

    if (!res.body) throw new Error('No response body from Kiro API');

    for await (const msg of parseEventStream(res.body)) {
      const eventType = msg.headers[':event-type'];
      if (!msg.payload) continue;

      try {
        const data = JSON.parse(msg.payload) as Record<string, unknown>;

        if (eventType === 'assistantResponseEvent' && typeof data.content === 'string') {
          yield { type: 'text', content: data.content };
        } else if (eventType === 'messageMetadataEvent') {
          const usage = data.tokenUsage as Record<string, number> | undefined;
          if (usage) {
            yield {
              type: 'metadata',
              outputTokens: usage.outputTokens ?? 0,
              inputTokens: (usage.uncachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0),
            };
          }
        }
      } catch {
        // Non-JSON payload — skip
      }
    }
  }

  /**
   * Convert OpenAI messages into Kiro's conversation format.
   *
   * - system messages → injected as first history entry (user + assistant "OK" pair)
   * - multi-turn → alternating userInputMessage / assistantResponseMessage in history
   * - last user message → currentMessage
   */
  private buildConversation(
    messages: ChatMessage[],
    kiroModel: string,
  ): { history: KiroHistoryEntry[]; currentContent: string } {
    const history: KiroHistoryEntry[] = [];
    const systemParts: string[] = [];
    const conversation: ChatMessage[] = [];

    for (const m of messages) {
      if (m.role === 'system') {
        systemParts.push(m.content);
      } else {
        conversation.push(m);
      }
    }

    // Inject system prompt as first history pair
    if (systemParts.length > 0) {
      history.push({
        userInputMessage: {
          content: systemParts.join('\n\n'),
          modelId: kiroModel,
          origin: 'AI_EDITOR',
        },
      });
      history.push({
        assistantResponseMessage: { content: 'OK' },
      });
    }

    // Pop the last user message as currentMessage
    const lastMsg = conversation.length > 0 ? conversation.pop()! : null;
    const currentContent = lastMsg?.content ?? '';

    // Remaining conversation → history (alternating user/assistant pairs)
    for (const m of conversation) {
      if (m.role === 'user') {
        history.push({
          userInputMessage: {
            content: m.content,
            modelId: kiroModel,
            origin: 'AI_EDITOR',
          },
        });
      } else if (m.role === 'assistant') {
        history.push({
          assistantResponseMessage: { content: m.content },
        });
      }
    }

    // Kiro requires history to alternate user/assistant.
    // If history ends with a user message (no assistant reply), pad with "OK".
    if (history.length > 0 && 'userInputMessage' in history[history.length - 1]) {
      history.push({
        assistantResponseMessage: { content: 'OK' },
      });
    }

    return { history, currentContent };
  }

  private resolveModel(requestModel: string): string {
    let model = requestModel;
    if (model.startsWith('kiro:')) {
      model = model.slice('kiro:'.length);
    }
    // Pass through any model name; modelMapping will resolve it for the API
    return model || this.config.defaultModel;
  }
}

type KiroEvent =
  | { type: 'text'; content: string }
  | { type: 'metadata'; outputTokens: number; inputTokens: number };

type KiroHistoryEntry =
  | { userInputMessage: { content: string; modelId: string; origin: string } }
  | { assistantResponseMessage: { content: string } };

interface KiroRemoteModel {
  modelId: string;
  modelName?: string;
  description?: string;
  rateMultiplier?: number;
  rateUnit?: string;
  supportedInputTypes?: string[];
  tokenLimits?: Record<string, number>;
}
