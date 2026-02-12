import type { Provider } from '../types/provider.js';
import type { ModelInfo } from '../types/openai.js';

export class ProviderRegistry {
  private providers = new Map<string, Provider>();
  private aliases: Record<string, string>;

  constructor(aliases: Record<string, string> = {}) {
    this.aliases = aliases;
  }

  register(provider: Provider): void {
    this.providers.set(provider.name, provider);
  }

  /**
   * Resolve a model string to { provider, model }.
   *
   * Resolution order:
   * 1. Check aliases (e.g. "gpt-4" → "claude-code:sonnet")
   * 2. Check "provider:model" prefix
   * 3. Try each registered provider
   */
  resolve(model: string): { provider: Provider; model: string } | null {
    // 1. Alias lookup
    const aliased = this.aliases[model];
    if (aliased) {
      return this.resolve(aliased);
    }

    // 2. Explicit "provider:model" prefix
    const colonIdx = model.indexOf(':');
    if (colonIdx !== -1) {
      const providerName = model.slice(0, colonIdx);
      const modelId = model.slice(colonIdx + 1);
      const provider = this.providers.get(providerName);
      if (provider) {
        return { provider, model: modelId };
      }
    }

    // 3. Pass the raw model to the first available provider
    for (const provider of this.providers.values()) {
      return { provider, model };
    }

    return null;
  }

  /** Collect models from all providers. */
  async listAllModels(): Promise<ModelInfo[]> {
    const models: ModelInfo[] = [];
    for (const provider of this.providers.values()) {
      try {
        models.push(...await provider.listModels());
      } catch (err) {
        console.error(`[registry] Failed to list models for ${provider.name}:`, err);
      }
    }
    return models;
  }

  /** Get all registered providers. */
  allProviders(): Provider[] {
    return Array.from(this.providers.values());
  }
}
