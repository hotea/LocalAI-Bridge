const TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token';
const EDITOR_VERSION = 'vscode/1.104.1';

export interface CopilotSessionToken {
  token: string;
  expiresAt: number; // Unix seconds
  endpoints: {
    api: string;
  };
}

/**
 * Exchange a GitHub OAuth token (ghu_xxx / gho_xxx) for a short-lived
 * Copilot session token (~30 min TTL).
 */
async function fetchSessionToken(oauthToken: string): Promise<CopilotSessionToken> {
  const res = await fetch(TOKEN_URL, {
    headers: {
      Authorization: `token ${oauthToken}`,
      Accept: 'application/json',
      'Editor-Version': EDITOR_VERSION,
      'User-Agent': `LocalAI-Bridge ${EDITOR_VERSION}`,
    },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Copilot token exchange failed (${res.status}): ${body}`);
  }

  const data = (await res.json()) as {
    token: string;
    expires_at: number;
    endpoints: { api: string };
  };

  return {
    token: data.token,
    expiresAt: data.expires_at,
    endpoints: { api: data.endpoints.api },
  };
}

/**
 * Manages a Copilot session token with automatic refresh.
 */
export class CopilotTokenManager {
  private oauthToken: string;
  private session: CopilotSessionToken | null = null;

  constructor(oauthToken: string) {
    this.oauthToken = oauthToken;
  }

  /** Get a valid session token, refreshing if needed. */
  async getSessionToken(): Promise<CopilotSessionToken> {
    const now = Math.floor(Date.now() / 1000);

    // Refresh 60 s before expiry
    if (!this.session || this.session.expiresAt - 60 < now) {
      this.session = await fetchSessionToken(this.oauthToken);
    }

    return this.session;
  }
}
