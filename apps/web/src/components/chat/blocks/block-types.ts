/**
 * story 5061 (K1) — the chat block vocabulary v1 as the WEB reads it. The server (services/chat_blocks.py) validates the same closed list; a type this build does not know is skipped by the renderer, never drawn
 * as something it is not (an older web meeting a newer server). A block says only MEANING (a status · a primary choice); the look is the design system's.
 */
export type ProgressStatus = 'pending' | 'active' | 'done' | 'blocked';
export const PROGRESS_STATUSES: readonly ProgressStatus[] = ['pending', 'active', 'done', 'blocked'];

export interface HeaderBlock { type: 'header'; text: string }
export interface TextBlock { type: 'text'; text: string }
export interface FieldsBlock { type: 'fields'; fields: Array<{ label: string; value: string; strike?: boolean }> }
export interface DividerBlock { type: 'divider' }
export interface ContextBlock { type: 'context'; text: string }
export interface RefBlock { type: 'ref'; kind: string; ref: string }
export interface ProgressItem { label: string; status: ProgressStatus; detail?: string; percent?: number; ref?: { kind: string; ref: string } }
export interface ProgressBlock { type: 'progress'; title?: string; items: ProgressItem[] }
export interface TableBlock { type: 'table'; columns: string[]; rows: string[][] }

export type ChatBlock = HeaderBlock | TextBlock | FieldsBlock | DividerBlock | ContextBlock | RefBlock | ProgressBlock | TableBlock;
export const BLOCK_TYPES = ['header', 'text', 'fields', 'divider', 'context', 'ref', 'progress', 'table'] as const;

// ── story 5066 (K5) — the v2 blocks (the card catalogue's materials). The server list (services/chat_blocks.py) grows with them when the mock is approved; until then `BLOCK_TYPES` above stays the server's v1 and the parser reads v1 only.
export type StateWord = 'working' | 'waiting' | 'done' | 'blocked' | 'failed';
export const STATE_WORDS: readonly StateWord[] = ['working', 'waiting', 'done', 'blocked', 'failed'];
export type StepState = 'done' | 'active' | 'pending' | 'failed';
export type CheckState = 'pass' | 'fail' | 'wait';
export interface Delta { dir: 'up' | 'down' | 'flat'; text: string; good?: boolean }

export interface StatusBlock { type: 'status'; state: StateWord; text?: string }
export interface StatBlock { type: 'stat'; items: Array<{ label: string; value: string; unit?: string; delta?: Delta }> }
export interface StepsBlock { type: 'steps'; items: Array<{ label: string; state: StepState; time?: string }> }
export interface ChecklistBlock { type: 'checklist'; items: Array<{ label: string; state: CheckState; note?: string }> }
export interface CodeBlock { type: 'code'; text: string; title?: string }
export interface DetailsBlock { type: 'details'; summary?: string; text: string; open?: boolean }
export interface ImageBlock { type: 'image'; images: Array<{ src: string; alt: string; caption?: string }> }
export interface LinksBlock { type: 'links'; items: Array<{ label: string; kind: 'pr' | 'file' | 'link' | 'doc'; meta?: string }> }
export interface NextBlock { type: 'next'; text: string; who?: string }
export interface ChartBlock { type: 'chart'; kind: 'bar' | 'line'; labels: string[]; series: Array<{ name: string; points: number[] }> }
// the K2 pictures (the answer is K2 · input comes after K2): only the places where the buttons / fields stand
export interface ActionsBlock { type: 'actions'; items: Array<{ label: string; tone?: 'primary' | 'danger' }> }
export interface ChoiceListBlock { type: 'choices'; options: Array<{ label: string; hint?: string; recommended?: boolean; votes?: number }>; total?: number }
export interface InputBlock { type: 'input'; label: string; kind: 'text' | 'date' | 'choice'; placeholder?: string }
export type ChatBlockV2 = ChatBlock | StatusBlock | StatBlock | StepsBlock | ChecklistBlock | CodeBlock | DetailsBlock | ImageBlock | LinksBlock | NextBlock | ChartBlock | ActionsBlock | ChoiceListBlock | InputBlock;
export const BLOCK_TYPES_V2 = ['status', 'stat', 'steps', 'checklist', 'code', 'details', 'image', 'links', 'next', 'chart'] as const;
