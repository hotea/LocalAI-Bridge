import { execSync } from 'node:child_process';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = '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';
const LOAD_CODE_ASSIST_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';

interface TokenData {
  accessToken: string;
  expiresAt: number; // Unix ms
}

/**
 * Manages Google OAuth tokens for the Antigravity provider.
 *
 * Supports two modes:
 * 1. Refresh token mode: exchanges refresh token for access token, manages expiry
 * 2. VscDB mode: re-reads access token from Antigravity IDE's SQLite DB on each
 *    request, since the IDE keeps it fresh
 */
export class AntigravityTokenManager {
  private refreshToken: string | null;
  private vscdbPath: string | null;
  private tokenData: TokenData | null = null;
  private projectId: string | null = null;

  constructor(opts: {
    refreshToken?: string;
    accessToken?: string;
    vscdbPath?: string;
  }) {
    this.refreshToken = opts.refreshToken ?? null;
    this.vscdbPath = opts.vscdbPath ?? null;
    if (opts.accessToken && !opts.vscdbPath) {
      this.tokenData = { accessToken: opts.accessToken, expiresAt: Date.now() + 3600_000 };
    }
  }

  /** Get a valid access token. */
  async getAccessToken(): Promise<string> {
    // VscDB mode: re-read from IDE database each time (IDE keeps it fresh)
    if (this.vscdbPath) {
      const token = readAccessTokenFromVscdb(this.vscdbPath);
      if (token) return token;
      throw new Error('Failed to read access token from Antigravity IDE database — is the IDE still running?');
    }

    // Refresh token mode
    if (this.refreshToken) {
      if (!this.tokenData || Date.now() > this.tokenData.expiresAt - 60_000) {
        this.tokenData = await this.refreshAccessToken();
      }
      return this.tokenData.accessToken;
    }

    // Static access token fallback
    if (this.tokenData) {
      return this.tokenData.accessToken;
    }

    throw new Error('No access token available');
  }

  /** Get the Cloud AI Companion project ID, fetching if needed. */
  async getProjectId(): Promise<string> {
    if (!this.projectId) {
      this.projectId = await this.fetchProjectId();
    }
    return this.projectId;
  }

  private async refreshAccessToken(): Promise<TokenData> {
    if (!this.refreshToken) {
      throw new Error('No refresh token available');
    }

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        grant_type: 'refresh_token',
        refresh_token: this.refreshToken,
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Google OAuth token refresh failed (${res.status}): ${body}`);
    }

    const data = (await res.json()) as {
      access_token: string;
      expires_in: number;
    };

    return {
      accessToken: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000,
    };
  }

  private async fetchProjectId(): Promise<string> {
    try {
      const accessToken = await this.getAccessToken();

      const res = await fetch(LOAD_CODE_ASSIST_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      if (!res.ok) {
        throw new Error(`loadCodeAssist failed (${res.status})`);
      }

      const data = (await res.json()) as { cloudaicompanionProject?: string };
      if (data.cloudaicompanionProject) {
        return data.cloudaicompanionProject;
      }
    } catch (err) {
      console.warn('[antigravity] Failed to fetch project ID, using generated ID:', err instanceof Error ? err.message : err);
    }

    // Fallback: generate a mock project ID (same pattern as anti-api)
    return generateMockProjectId();
  }
}

/** Read the latest access token directly from VscDB via sqlite3 CLI. */
function readAccessTokenFromVscdb(filePath: string): string | null {
  try {
    const query = `SELECT value FROM ItemTable WHERE key = 'antigravityAuthStatus';`;
    const output = execSync(
      `sqlite3 "${filePath}" "${query}"`,
      { encoding: 'utf-8', timeout: 5000, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    if (!output) return null;

    const data = JSON.parse(output.trim()) as { apiKey?: string };
    return data.apiKey ?? null;
  } catch {
    return null;
  }
}

function generateMockProjectId(): string {
  const adj = ['useful', 'bright', 'swift', 'calm', 'bold'];
  const noun = ['fuze', 'wave', 'spark', 'flow', 'core'];
  const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)];
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${pick(adj)}-${pick(noun)}-${suffix}`;
}
