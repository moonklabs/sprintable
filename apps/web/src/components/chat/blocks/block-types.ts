/**
 * story 5061 (K1) — the chat block vocabulary v1 as the WEB reads it. The server (services/chat_blocks.py) validates the same closed list; a type this build does not know is skipped by the renderer, never drawn
 * as something it is not (an older web meeting a newer server). A block says only MEANING (a status · a primary choice); the look is the design system's.
 */
export type ProgressStatus = 'pending' | 'active' | 'done' | 'blocked';
export const PROGRESS_STATUSES: readonly ProgressStatus[] = ['pending', 'active', 'done', 'blocked'];

export interface HeaderBlock { type: 'header'; text: string }
export interface TextBlock { type: 'text'; text: string }
export interface FieldsBlock { type: 'fields'; fields: Array<{ label: string; value: string }> }
export interface DividerBlock { type: 'divider' }
export interface ContextBlock { type: 'context'; text: string }
export interface RefBlock { type: 'ref'; kind: string; ref: string }
export interface ProgressItem { label: string; status: ProgressStatus; detail?: string; percent?: number; ref?: { kind: string; ref: string } }
export interface ProgressBlock { type: 'progress'; title?: string; items: ProgressItem[] }
export interface TableBlock { type: 'table'; columns: string[]; rows: string[][] }

export type ChatBlock = HeaderBlock | TextBlock | FieldsBlock | DividerBlock | ContextBlock | RefBlock | ProgressBlock | TableBlock;
export const BLOCK_TYPES = ['header', 'text', 'fields', 'divider', 'context', 'ref', 'progress', 'table'] as const;
