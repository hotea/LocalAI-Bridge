import type { Readable } from 'node:stream';
import type { ClaudeStreamLine } from '../../types/claude-cli.js';

/**
 * Async generator that reads newline-delimited JSON from a readable stream
 * and yields typed `ClaudeStreamLine` objects.
 *
 * Handles partial lines (buffering) and silently skips non-JSON lines.
 */
export async function* parseStream(
  stream: Readable,
): AsyncGenerator<ClaudeStreamLine, void, unknown> {
  let buffer = '';

  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf-8');

    let newlineIdx: number;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newlineIdx).trim();
      buffer = buffer.slice(newlineIdx + 1);

      if (line.length === 0) continue;

      try {
        const parsed = JSON.parse(line) as ClaudeStreamLine;
        yield parsed;
      } catch {
        // Skip non-JSON lines (e.g. CLI warnings)
      }
    }
  }

  // Process any remaining data in the buffer
  const remaining = buffer.trim();
  if (remaining.length > 0) {
    try {
      const parsed = JSON.parse(remaining) as ClaudeStreamLine;
      yield parsed;
    } catch {
      // Skip
    }
  }
}
