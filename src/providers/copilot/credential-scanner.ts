import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * Scan for GitHub Copilot OAuth tokens stored locally by VS Code / Neovim plugins.
 *
 * Known paths:
 *   ~/.config/github-copilot/hosts.json
 *   ~/.config/github-copilot/apps.json
 *
 * On Windows:
 *   %LOCALAPPDATA%/github-copilot/hosts.json
 *   %LOCALAPPDATA%/github-copilot/apps.json
 */

export interface CopilotCredential {
  oauthToken: string;
  user?: string;
  source: string;
}

export function scanCopilotCredentials(): CopilotCredential | null {
  const home = homedir();

  const candidates =
    process.platform === 'win32'
      ? [
          join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'github-copilot', 'hosts.json'),
          join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'github-copilot', 'apps.json'),
        ]
      : [
          join(home, '.config', 'github-copilot', 'hosts.json'),
          join(home, '.config', 'github-copilot', 'apps.json'),
        ];

  for (const filePath of candidates) {
    const cred = tryReadCopilotFile(filePath);
    if (cred) return cred;
  }

  return null;
}

function tryReadCopilotFile(filePath: string): CopilotCredential | null {
  if (!existsSync(filePath)) return null;

  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, Record<string, string>>;

    for (const [key, value] of Object.entries(raw)) {
      if (key === 'github.com' || key.startsWith('github.com:')) {
        const token = value.oauth_token;
        if (token) {
          return {
            oauthToken: token,
            user: value.user,
            source: filePath,
          };
        }
      }
    }
  } catch {
    // Malformed file — skip
  }

  return null;
}
