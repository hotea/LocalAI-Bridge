import type { ChatCompletionRequest, ChatCompletionResponse, ChatCompletionChunk, ModelInfo } from './openai.js';

export interface Provider {
  readonly name: string;

  /** Check if the provider's underlying tool is available. */
  healthCheck(): Promise<{ ok: boolean; message: string }>;

  /** Return models this provider can serve. */
  listModels(): Promise<ModelInfo[]>;

  /** Non-streaming completion. */
  complete(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResponse>;

  /** Streaming completion — yields SSE chunks. */
  completeStream(
    request: ChatCompletionRequest,
    signal?: AbortSignal,
  ): AsyncGenerator<ChatCompletionChunk, void, unknown>;
}
