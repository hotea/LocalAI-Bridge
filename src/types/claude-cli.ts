/**
 * Types for Claude CLI `--output-format stream-json` output.
 *
 * Each line of stdout is a JSON object with a top-level `type` field.
 */

// ── Top-level line types ─────────────────────────────────

export interface SystemLine {
  type: 'system';
  subtype: string;
  [key: string]: unknown;
}

export interface AssistantLine {
  type: 'assistant';
  message: {
    id: string;
    type: 'message';
    role: 'assistant';
    content: ContentBlock[];
    model: string;
    stop_reason: string | null;
    stop_sequence: string | null;
    usage: { input_tokens: number; output_tokens: number };
  };
  session_id: string;
}

export interface ResultLine {
  type: 'result';
  subtype: 'success' | 'error';
  cost_usd: number;
  is_error: boolean;
  duration_ms: number;
  duration_api_ms: number;
  num_turns: number;
  result?: string;
  session_id: string;
  total_cost_usd?: number;
}

// ── stream_event subtypes ────────────────────────────────

export interface StreamEventLine {
  type: 'stream_event';
  event: StreamEvent;
}

export type StreamEvent =
  | MessageStartEvent
  | ContentBlockStartEvent
  | ContentBlockDeltaEvent
  | ContentBlockStopEvent
  | MessageDeltaEvent
  | MessageStopEvent;

export interface MessageStartEvent {
  type: 'message_start';
  message: {
    id: string;
    type: 'message';
    role: 'assistant';
    content: unknown[];
    model: string;
    stop_reason: string | null;
    stop_sequence: string | null;
    usage: { input_tokens: number; output_tokens: number };
  };
}

export interface ContentBlockStartEvent {
  type: 'content_block_start';
  index: number;
  content_block: { type: 'text'; text: string };
}

export interface ContentBlockDeltaEvent {
  type: 'content_block_delta';
  index: number;
  delta: { type: 'text_delta'; text: string };
}

export interface ContentBlockStopEvent {
  type: 'content_block_stop';
  index: number;
}

export interface MessageDeltaEvent {
  type: 'message_delta';
  delta: { stop_reason: string; stop_sequence: string | null };
  usage: { output_tokens: number };
}

export interface MessageStopEvent {
  type: 'message_stop';
}

// ── Content blocks ───────────────────────────────────────

export interface TextContentBlock {
  type: 'text';
  text: string;
}

export type ContentBlock = TextContentBlock;

// ── Union of all line types ──────────────────────────────

export type ClaudeStreamLine =
  | SystemLine
  | AssistantLine
  | ResultLine
  | StreamEventLine;
