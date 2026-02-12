import type { KiroCredential, IdcClientInfo } from './credential-scanner.js';
import { loadIdcClientInfo } from './credential-scanner.js';

const SOCIAL_REFRESH_URL = 'https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken';
const IDC_TOKEN_URL = 'https://oidc.us-east-1.amazonaws.com/token';

export class KiroTokenManager {
  private credential: KiroCredential;
  private idcClient: IdcClientInfo | null = null;

  constructor(credential: KiroCredential) {
    this.credential = credential;

    if (credential.authMethod === 'IdC' && credential.clientIdHash) {
      this.idcClient = loadIdcClientInfo(credential.clientIdHash);
    }
  }

  /** Get a valid access token, refreshing if expired. */
  async getAccessToken(): Promise<string> {
    if (this.isExpired()) {
      await this.refresh();
    }
    return this.credential.accessToken;
  }

  get region(): string {
    return this.credential.region;
  }

  private isExpired(): boolean {
    try {
      const expiry = new Date(this.credential.expiresAt).getTime();
      return Date.now() > expiry - 60_000; // 60 s margin
    } catch {
      return true;
    }
  }

  private async refresh(): Promise<void> {
    if (this.credential.authMethod === 'IdC') {
      await this.refreshIdC();
    } else {
      await this.refreshSocial();
    }
  }

  private async refreshSocial(): Promise<void> {
    const res = await fetch(SOCIAL_REFRESH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: this.credential.refreshToken }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Kiro Social token refresh failed (${res.status}): ${body}`);
    }

    const data = (await res.json()) as {
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
    };

    this.credential.accessToken = data.accessToken;
    this.credential.refreshToken = data.refreshToken;
    this.credential.expiresAt = new Date(Date.now() + data.expiresIn * 1000).toISOString();
  }

  private async refreshIdC(): Promise<void> {
    if (!this.idcClient) {
      throw new Error('IdC refresh requires clientId/clientSecret — companion file not found');
    }

    const res = await fetch(IDC_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: this.idcClient.clientId,
        clientSecret: this.idcClient.clientSecret,
        refreshToken: this.credential.refreshToken,
        grantType: 'refresh_token',
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Kiro IdC token refresh failed (${res.status}): ${body}`);
    }

    const data = (await res.json()) as {
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
    };

    this.credential.accessToken = data.accessToken;
    this.credential.refreshToken = data.refreshToken;
    this.credential.expiresAt = new Date(Date.now() + data.expiresIn * 1000).toISOString();
  }
}
