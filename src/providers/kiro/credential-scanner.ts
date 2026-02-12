import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * Scan for Kiro authentication tokens stored by the Kiro IDE.
 *
 * Known paths:
 *   ~/.aws/sso/cache/kiro-auth-token.json        (primary)
 *   ~/.aws/sso/cache/*.json                       (fallback scan)
 */

export interface KiroCredential {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;           // ISO 8601
  authMethod: 'Social' | 'IdC';
  region: string;
  clientIdHash?: string;
  source: string;
}

export interface IdcClientInfo {
  clientId: string;
  clientSecret: string;
}

export function scanKiroCredentials(): KiroCredential | null {
  const home = homedir();
  const ssoCacheDir = join(home, '.aws', 'sso', 'cache');

  // Try the well-known file first
  const primaryPath = join(ssoCacheDir, 'kiro-auth-token.json');
  const cred = tryReadKiroFile(primaryPath);
  if (cred) return cred;

  // Fallback: scan all JSON files in sso cache
  if (existsSync(ssoCacheDir)) {
    try {
      const files = readdirSync(ssoCacheDir).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        const filePath = join(ssoCacheDir, file);
        const c = tryReadKiroFile(filePath);
        if (c) return c;
      }
    } catch {
      // permission error, etc.
    }
  }

  return null;
}

/**
 * For IdC auth method, load the companion OIDC client registration
 * stored at ~/.aws/sso/cache/{clientIdHash}.json
 */
export function loadIdcClientInfo(clientIdHash: string): IdcClientInfo | null {
  const home = homedir();
  const filePath = join(home, '.aws', 'sso', 'cache', `${clientIdHash}.json`);

  if (!existsSync(filePath)) return null;

  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    const clientId = raw.clientId as string | undefined;
    const clientSecret = raw.clientSecret as string | undefined;
    if (clientId && clientSecret) {
      return { clientId, clientSecret };
    }
  } catch {
    // skip
  }

  return null;
}

export interface KiroProfile {
  arn: string;
  name: string;
}

/**
 * Read the Kiro profile from the IDE's persistent storage.
 * Falls back to well-known fixed profile ARNs for Social auth.
 */
export function scanKiroProfile(authMethod?: 'Social' | 'IdC'): KiroProfile | null {
  const home = homedir();

  // Try macOS path first
  const macPath = join(home, 'Library', 'Application Support', 'Kiro', 'User', 'globalStorage', 'kiro.kiroagent', 'profile.json');
  // Linux / fallback
  const linuxPath = join(home, '.config', 'Kiro', 'User', 'globalStorage', 'kiro.kiroagent', 'profile.json');

  for (const p of [macPath, linuxPath]) {
    if (existsSync(p)) {
      try {
        const raw = JSON.parse(readFileSync(p, 'utf-8')) as Record<string, unknown>;
        if (typeof raw.arn === 'string') {
          return { arn: raw.arn, name: (raw.name as string) ?? '' };
        }
      } catch {
        // skip
      }
    }
  }

  // Fixed profile ARNs used by Kiro for GitHub/Google social auth
  if (authMethod === 'Social') {
    return {
      arn: 'arn:aws:codewhisperer:us-east-1:699475941385:profile/EHGA3GRVQMUK',
      name: 'FixedSocialProfile',
    };
  }

  return null;
}

function tryReadKiroFile(filePath: string): KiroCredential | null {
  if (!existsSync(filePath)) return null;

  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>;

    const accessToken = raw.accessToken as string | undefined;
    const refreshToken = raw.refreshToken as string | undefined;

    if (!accessToken || !refreshToken) return null;

    // Must look like a Kiro/CodeWhisperer token (has authMethod or provider field)
    const authMethod = (raw.authMethod as string) ?? 'Social';
    const provider = raw.provider as string | undefined;
    if (!raw.authMethod && !provider) return null;

    return {
      accessToken,
      refreshToken,
      expiresAt: (raw.expiresAt as string) ?? new Date().toISOString(),
      authMethod: authMethod === 'IdC' ? 'IdC' : 'Social',
      region: (raw.region as string) ?? 'us-east-1',
      clientIdHash: raw.clientIdHash as string | undefined,
      source: filePath,
    };
  } catch {
    return null;
  }
}
