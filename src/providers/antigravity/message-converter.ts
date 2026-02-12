import { randomUUID } from 'node:crypto';
import type { ChatMessage } from '../../types/openai.js';

interface GeminiPart {
  text: string;
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiSafetySettings {
  category: string;
  threshold: string;
}

export interface AntigravityRequest {
  model: string;
  userAgent: string;
  requestType: string;
  project: string;
  requestId: string;
  request: {
    contents: GeminiContent[];
    systemInstruction?: { parts: GeminiPart[] };
    sessionId: string;
    safetySettings: GeminiSafetySettings[];
    generationConfig: { maxOutputTokens: number };
  };
}

const SAFETY_SETTINGS: GeminiSafetySettings[] = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'OFF' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'OFF' },
];

const USER_AGENT = 'antigravity/1.15.8 macos/arm64';

/** Convert OpenAI messages to Gemini contents format. */
export function toGeminiContents(messages: ChatMessage[]): {
  contents: GeminiContent[];
  systemInstruction?: { parts: GeminiPart[] };
} {
  const systemParts: string[] = [];
  const contents: GeminiContent[] = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
    } else {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      });
    }
  }

  // Ensure contents start with a user message (Gemini requirement)
  if (contents.length > 0 && contents[0].role === 'model') {
    contents.unshift({ role: 'user', parts: [{ text: '' }] });
  }

  return {
    contents,
    ...(systemParts.length > 0
      ? { systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] } }
      : {}),
  };
}

/** Build the full Antigravity request body (for streamGenerateContent). */
export function buildRequest(
  model: string,
  messages: ChatMessage[],
  projectId: string,
  maxTokens?: number,
): AntigravityRequest {
  const { contents, systemInstruction } = toGeminiContents(messages);

  return {
    model,
    userAgent: USER_AGENT,
    requestType: 'agent',
    project: projectId,
    requestId: `agent-${randomUUID()}`,
    request: {
      contents,
      ...(systemInstruction ? { systemInstruction } : {}),
      sessionId: randomUUID(),
      safetySettings: SAFETY_SETTINGS,
      generationConfig: { maxOutputTokens: maxTokens ?? 64000 },
    },
  };
}

