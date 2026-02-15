import { Hono } from 'hono';
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppConfig } from '../config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '../..');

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
      result[key] = deepMerge(baseVal as AnyObject, overVal as AnyObject);
    } else {
      result[key] = overVal;
    }
  }
  return result;
}

function loadCurrentConfig(): AppConfig {
  const defaultPath = resolve(PROJECT_ROOT, 'config.default.json');
  const defaultConfig = JSON.parse(readFileSync(defaultPath, 'utf-8')) as AppConfig;

  const userPath = resolve(PROJECT_ROOT, 'config.json');
  if (existsSync(userPath)) {
    const userConfig = JSON.parse(readFileSync(userPath, 'utf-8')) as AnyObject;
    return deepMerge(defaultConfig as unknown as AnyObject, userConfig) as unknown as AppConfig;
  }

  return defaultConfig;
}

function saveUserConfig(config: Partial<AppConfig>): void {
  const userPath = resolve(PROJECT_ROOT, 'config.json');
  writeFileSync(userPath, JSON.stringify(config, null, 2) + '\n');
}

export function configRoute(): Hono {
  const router = new Hono();

  // GET /api/config - Get current configuration
  router.get('/api/config', (c) => {
    try {
      const config = loadCurrentConfig();
      return c.json(config);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      return c.json({ error: 'Failed to load config', details: message }, 500);
    }
  });

  // PUT /api/config - Update configuration
  router.put('/api/config', async (c) => {
    try {
      const newConfig = await c.req.json() as Partial<AppConfig>;

      // Validate basic structure
      if (typeof newConfig !== 'object' || newConfig === null) {
        return c.json({ error: 'Invalid config format' }, 400);
      }

      // Load default config for comparison
      const defaultPath = resolve(PROJECT_ROOT, 'config.default.json');
      const defaultConfig = JSON.parse(readFileSync(defaultPath, 'utf-8')) as AppConfig;

      // Only save the differences from default config
      const userConfig: AnyObject = {};

      // Handle host and port
      if (newConfig.host !== undefined && newConfig.host !== defaultConfig.host) {
        userConfig.host = newConfig.host;
      }
      if (newConfig.port !== undefined && newConfig.port !== defaultConfig.port) {
        userConfig.port = newConfig.port;
      }

      // Handle providers - save all provider configs that differ from default
      if (newConfig.providers) {
        const providersConfig: AnyObject = {};
        for (const [name, providerConfig] of Object.entries(newConfig.providers)) {
          const defaultProvider = defaultConfig.providers[name as keyof typeof defaultConfig.providers];
          if (defaultProvider && JSON.stringify(providerConfig) !== JSON.stringify(defaultProvider)) {
            providersConfig[name] = providerConfig;
          }
        }
        if (Object.keys(providersConfig).length > 0) {
          userConfig.providers = providersConfig;
        }
      }

      // Handle model aliases
      if (newConfig.modelAliases) {
        if (JSON.stringify(newConfig.modelAliases) !== JSON.stringify(defaultConfig.modelAliases)) {
          userConfig.modelAliases = newConfig.modelAliases;
        }
      }

      // Save to config.json
      saveUserConfig(userConfig as Partial<AppConfig>);

      return c.json({
        ok: true,
        message: 'Configuration saved. Some changes may require a server restart.',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      return c.json({ error: 'Failed to save config', details: message }, 500);
    }
  });

  // POST /api/config/reset - Reset to default configuration
  router.post('/api/config/reset', (c) => {
    try {
      const userPath = resolve(PROJECT_ROOT, 'config.json');

      // Remove user config file if it exists
      if (existsSync(userPath)) {
        writeFileSync(userPath, '{}\n');
      }

      return c.json({
        ok: true,
        message: 'Configuration reset to defaults. Server restart may be required.',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      return c.json({ error: 'Failed to reset config', details: message }, 500);
    }
  });

  // GET /api/config/default - Get default configuration
  router.get('/api/config/default', (c) => {
    try {
      const defaultPath = resolve(PROJECT_ROOT, 'config.default.json');
      const defaultConfig = JSON.parse(readFileSync(defaultPath, 'utf-8'));
      return c.json(defaultConfig);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      return c.json({ error: 'Failed to load default config', details: message }, 500);
    }
  });

  return router;
}
