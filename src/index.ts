import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { ProviderRegistry } from './providers/registry.js';
import { ClaudeCodeProvider } from './providers/claude-code/index.js';
import { CopilotProvider } from './providers/copilot/index.js';
import { KiroProvider } from './providers/kiro/index.js';
import { AntigravityProvider } from './providers/antigravity/index.js';
import { createApp } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();

  // Build provider registry
  const registry = new ProviderRegistry(config.modelAliases);

  // ── Claude Code (subprocess) ───────────────────────────
  if (config.providers['claude-code'].enabled) {
    const provider = new ClaudeCodeProvider(config.providers['claude-code']);
    const health = await provider.healthCheck();
    if (health.ok) {
      registry.register(provider);
      console.log(`[provider] claude-code registered — ${health.message}`);
    } else {
      console.warn(`[provider] claude-code unavailable — ${health.message}`);
    }
  }

  // ── GitHub Copilot (auto-scan credentials) ─────────────
  if (config.providers.copilot.enabled) {
    const provider = new CopilotProvider(config.providers.copilot);
    const initResult = provider.init();
    if (initResult.ok) {
      registry.register(provider);
      console.log(`[provider] copilot registered — ${initResult.message}`);
    } else {
      console.warn(`[provider] copilot unavailable — ${initResult.message}`);
    }
  }

  // ── Kiro (auto-scan credentials) ───────────────────────
  if (config.providers.kiro.enabled) {
    const provider = new KiroProvider(config.providers.kiro);
    const initResult = provider.init();
    if (initResult.ok) {
      registry.register(provider);
      console.log(`[provider] kiro registered — ${initResult.message}`);
    } else {
      console.warn(`[provider] kiro unavailable — ${initResult.message}`);
    }
  }

  // ── Antigravity (Google Cloud AI) ──────────────────────
  // Always register when enabled so models are listed in /v1/models.
  // API calls will fail with a clear error if not authenticated.
  if (config.providers.antigravity.enabled) {
    const provider = new AntigravityProvider(config.providers.antigravity);
    const initResult = provider.init();
    registry.register(provider);
    if (initResult.ok) {
      console.log(`[provider] antigravity registered — ${initResult.message}`);
    } else {
      console.log(`[provider] antigravity registered (no credentials) — ${initResult.message}`);
    }
  }

  const app = createApp(registry);

  const server = serve(
    { fetch: app.fetch, hostname: config.host, port: config.port },
    (info) => {
      console.log(`\nLocalAI-Bridge listening on http://${config.host}:${info.port}`);
      console.log('Press Ctrl+C to stop\n');
    },
  );

  // Graceful shutdown
  const shutdown = () => {
    console.log('\nShutting down...');
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
