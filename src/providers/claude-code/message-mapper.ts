import type { ChatMessage } from '../../types/openai.js';

export interface MappedArgs {
  prompt: string;
  systemPrompt?: string;
}

/**
 * Map OpenAI-style messages array into Claude CLI arguments.
 *
 * - `system` messages → combined into `--system-prompt`
 * - Single `user` message → direct `-p` value
 * - Multi-turn → formatted as `Human: / Assistant:` transcript
 */
export function mapMessages(messages: ChatMessage[]): MappedArgs {
  const systemParts: string[] = [];
  const conversationMessages: ChatMessage[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
    } else {
      conversationMessages.push(msg);
    }
  }

  const systemPrompt = systemParts.length > 0
    ? systemParts.join('\n\n')
    : undefined;

  // Single user message — use directly
  if (
    conversationMessages.length === 1 &&
    conversationMessages[0].role === 'user'
  ) {
    return { prompt: conversationMessages[0].content, systemPrompt };
  }

  // Multi-turn — format as transcript
  const transcript = conversationMessages
    .map((msg) => {
      const label = msg.role === 'user' ? 'Human' : 'Assistant';
      return `${label}: ${msg.content}`;
    })
    .join('\n\n');

  return { prompt: transcript, systemPrompt };
}
