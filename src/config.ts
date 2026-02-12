import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');

export interface ModelConfig {
  id: string;
  name: string;
}

export interface ClaudeCodeProviderConfig {
  enabled: boolean;
  cliBinary: string;
  defaultModel: string;
  models: ModelConfig[];
  timeoutMs: number;
  maxBudgetUsd: number | null;
}

export interface CopilotProviderConfig {
  enabled: boolean;
  oauthToken: string | null;
  defaultModel: string;
  models: ModelConfig[];
}

export interface KiroProviderConfig {
  enabled: boolean;
  defaultModel: string;
  models: ModelConfig[];
  modelMapping: Record<string, string>;
  region: string;
}

export interface AntigravityProviderConfig {
  enabled: boolean;
  refreshToken: string | null;
  defaultModel: string;
  models: ModelConfig[];
}

export interface AppConfig {
  host: string;
  port: number;
  providers: {
    'claude-code': ClaudeCodeProviderConfig;
    copilot: CopilotProviderConfig;
    kiro: KiroProviderConfig;
    antigravity: AntigravityProviderConfig;
  };
  modelAliases: Record<string, string>;
}

type AnyObject = Record<string, unknown>;

function deepMerge(base: AnyObject, override: AnyObject): AnyObject {
  const result: AnyObject = { ...base };
  for (const key of Object.keys(override)) {
    const baseVal = result[key];
    const overVal = override[key];
    if (
      baseVal !== null &&
      overVal !== null &&
      typeof baseVal === 'object' &&
      typeof overVal === 'object' &&
      !Array.isArray(baseVal) &&
      !Array.isArray(overVal)
    ) {
      result[key] = deepMerge(
        baseVal as AnyObject,
        overVal as AnyObject,
      );
    } else {
      result[key] = overVal;
    }
  }
  return result;
}

export function loadConfig(): AppConfig {
  const defaultPath = resolve(PROJECT_ROOT, 'config.default.json');
  const defaultConfig = JSON.parse(readFileSync(defaultPath, 'utf-8')) as AppConfig;

  const userPath = resolve(PROJECT_ROOT, 'config.json');
  let merged = defaultConfig;
  if (existsSync(userPath)) {
    const userConfig = JSON.parse(readFileSync(userPath, 'utf-8')) as Record<string, unknown>;
    merged = deepMerge(defaultConfig as unknown as AnyObject, userConfig) as unknown as AppConfig;
  }

  // Environment variable overrides
  if (process.env.LOCALAI_HOST) merged.host = process.env.LOCALAI_HOST;
  if (process.env.LOCALAI_PORT) merged.port = parseInt(process.env.LOCALAI_PORT, 10);
  if (process.env.LOCALAI_CLAUDE_BINARY) merged.providers['claude-code'].cliBinary = process.env.LOCALAI_CLAUDE_BINARY;

  return merged;
}
