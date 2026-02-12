import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { ClaudeCodeProviderConfig } from '../../config.js';
import type { MappedArgs } from './message-mapper.js';

export interface SpawnResult {
  stdout: Readable;
  process: ChildProcess;
  /** Call to kill the child process. */
  kill: () => void;
}

/**
 * Spawn a Claude CLI child process with the given arguments.
 *
 * Uses `spawn()` with an argument array — never `exec()` — to prevent
 * shell injection.
 */
export function spawnClaude(
  config: ClaudeCodeProviderConfig,
  mapped: MappedArgs,
  opts: {
    model?: string;
    streaming: boolean;
    signal?: AbortSignal;
  },
): SpawnResult {
  const args: string[] = [
    '-p', mapped.prompt,
    '--output-format', 'stream-json',
    '--verbose',
  ];

  if (opts.streaming) {
    args.push('--no-input');
  }

  const model = opts.model ?? config.defaultModel;
  args.push('--model', model);

  if (mapped.systemPrompt) {
    args.push('--system-prompt', mapped.systemPrompt);
  }

  if (config.maxBudgetUsd !== null) {
    args.push('--max-budget-usd', String(config.maxBudgetUsd));
  }

  const child = spawn(config.cliBinary, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
    timeout: config.timeoutMs,
  });

  const kill = () => {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  };

  // Wire up AbortSignal
  if (opts.signal) {
    if (opts.signal.aborted) {
      kill();
    } else {
      opts.signal.addEventListener('abort', kill, { once: true });
    }
  }

  return { stdout: child.stdout!, process: child, kill };
}
