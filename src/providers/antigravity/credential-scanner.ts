import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * Scan for Google OAuth refresh tokens stored by the Antigravity IDE.
 *
 * Antigravity is a VS Code-based IDE that stores state in a VscDB (SQLite)
 * database. The refresh token is embedded as a plain string inside the
 * binary database file, so we read the raw bytes and match the Google
 * refresh token pattern (`1//...`).
 *
 * Known data paths:
 *   macOS  — ~/Library/Application Support/Antigravity/User/globalStorage/state.vscdb
 *   Linux  — ~/.config/Antigravity/User/globalStorage/state.vscdb
 *   Windows — %APPDATA%/Antigravity/User/globalStorage/state.vscdb
 */

export interface AntigravityCredential {
  refreshToken?: string;
  accessToken?: string;
  source: string;
}

/** Return all candidate VscDB paths for the current platform. */
function getVscdbPaths(): string[] {
  const home = homedir();
  const paths: string[] = [];

  switch (process.platform) {
    case 'darwin':
      paths.push(
        join(home, 'Library', 'Application Support', 'Antigravity', 'User', 'globalStorage', 'state.vscdb'),
      );
      break;
    case 'linux':
      paths.push(
        join(home, '.config', 'Antigravity', 'User', 'globalStorage', 'state.vscdb'),
      );
      break;
    case 'win32': {
      const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
      paths.push(
        join(appData, 'Antigravity', 'User', 'globalStorage', 'state.vscdb'),
      );
      break;
    }
  }

  return paths;
}

/**
 * Try to extract Google OAuth tokens from a VscDB SQLite database.
 *
 * Antigravity stores auth data in ItemTable with key='antigravityAuthStatus'.
 * The value is a JSON string containing apiKey (access token) and other user info.
 */
function extractTokensFromVscdb(filePath: string): { accessToken?: string; refreshToken?: string } | null {
  try {
    // Try to use sqlite3 if available
    const { execSync } = require('node:child_process');
    const query = `SELECT value FROM ItemTable WHERE key = 'antigravityAuthStatus';`;
    const cmd = `echo "${query}" | sqlite3 "${filePath}" 2>/dev/null`;

    const output = execSync(cmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] });
    if (!output) return null;

    const data = JSON.parse(output.trim()) as { apiKey?: string; refreshToken?: string };
    return {
      accessToken: data.apiKey,
      refreshToken: data.refreshToken,
    };
  } catch {
    // Fallback: scan binary for patterns
    try {
      const buf = readFileSync(filePath);
      const raw = buf.toString('latin1');

      // Google OAuth refresh tokens: 1//<base64url chars>
      const refreshMatch = raw.match(/1\/\/[a-zA-Z0-9_\-]{20,}/);
      // Google access tokens: ya29.<base64url chars>
      const accessMatch = raw.match(/ya29\.[a-zA-Z0-9_\-]{100,}/);

      if (refreshMatch || accessMatch) {
        return {
          refreshToken: refreshMatch ? refreshMatch[0] : undefined,
          accessToken: accessMatch ? accessMatch[0] : undefined,
        };
      }
    } catch {
      // ignore
    }
    return null;
  }
}

/**
 * Scan local Antigravity IDE data directories for stored Google OAuth
 * refresh tokens.
 *
 * Also scans a fallback directory structure where some Antigravity
 * builds may store credentials as JSON files.
 */
export function scanAntigravityCredentials(debug = false): AntigravityCredential | null {
  // 1. Try VscDB paths
  const vscdbPaths = getVscdbPaths();
  if (debug) {
    console.log('[antigravity] Scanning VscDB paths:', vscdbPaths);
  }

  for (const dbPath of vscdbPaths) {
    if (debug) {
      console.log(`[antigravity] Checking: ${dbPath} — exists: ${existsSync(dbPath)}`);
    }
    if (!existsSync(dbPath)) continue;

    const tokens = extractTokensFromVscdb(dbPath);
    if (tokens && (tokens.refreshToken || tokens.accessToken)) {
      if (debug) {
        console.log(`[antigravity] Found tokens in ${dbPath}:`, {
          hasRefresh: !!tokens.refreshToken,
          hasAccess: !!tokens.accessToken,
        });
      }
      return {
        refreshToken: tokens.refreshToken,
        accessToken: tokens.accessToken,
        source: dbPath,
      };
    }
  }

  // 2. Fallback: scan JSON files in Antigravity config dirs that may
  //    contain a refreshToken field (some builds / plugins store creds
  //    as plain JSON alongside the VscDB).
  const home = homedir();
  const jsonDirs: string[] = [];

  switch (process.platform) {
    case 'darwin':
      jsonDirs.push(
        join(home, 'Library', 'Application Support', 'Antigravity', 'User', 'globalStorage'),
      );
      break;
    case 'linux':
      jsonDirs.push(
        join(home, '.config', 'Antigravity', 'User', 'globalStorage'),
      );
      break;
    case 'win32': {
      const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
      jsonDirs.push(
        join(appData, 'Antigravity', 'User', 'globalStorage'),
      );
      break;
    }
  }

  if (debug) {
    console.log('[antigravity] Scanning JSON fallback dirs:', jsonDirs);
  }

  for (const dir of jsonDirs) {
    if (debug) {
      console.log(`[antigravity] Checking JSON dir: ${dir} — exists: ${existsSync(dir)}`);
    }
    if (!existsSync(dir)) continue;

    try {
      const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
      if (debug) {
        console.log(`[antigravity] Found JSON files in ${dir}:`, files);
      }
      for (const file of files) {
        const filePath = join(dir, file);
        try {
          const data = JSON.parse(readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
          const token = (data.refreshToken ?? data.refresh_token) as string | undefined;
          if (token && typeof token === 'string' && token.startsWith('1//')) {
            if (debug) {
              console.log(`[antigravity] Found token in ${filePath}`);
            }
            return { refreshToken: token, source: filePath };
          }
        } catch {
          // not valid JSON, skip
        }
      }
    } catch (err) {
      if (debug) {
        console.log(`[antigravity] Error reading ${dir}:`, err);
      }
    }
  }

  if (debug) {
    console.log('[antigravity] No credentials found');
  }
  return null;
}
