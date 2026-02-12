import { randomBytes } from 'node:crypto';

/** Generate an OpenAI-style completion ID: `chatcmpl-<24 hex chars>`. */
export function generateId(): string {
  return `chatcmpl-${randomBytes(12).toString('hex')}`;
}

/** Generate an Anthropic-style message ID: `msg_<24 hex chars>`. */
export function generateMsgId(): string {
  return `msg_${randomBytes(12).toString('hex')}`;
}
