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

/** story 5062 (K2) — the blocks a PERSON answers by pressing (server `chat_blocks.py`: options 2..6 · actions 1..4 · unique `value`s) */
export interface ChoiceOption { value: string; label: string; hint?: string; recommended?: boolean }
/** `index` = the block's place in the STORED list (what the press names to the server; the drawn list may skip a block this build does not know, so the drawn position is not it) */
export interface ChoicesBlock { type: 'choices'; index: number; question: string; context?: string; options: ChoiceOption[] }
export interface ActionItem { value: string; label: string; style?: 'primary' | 'danger'; confirm?: string }
export interface ActionsBlock { type: 'actions'; index: number; actions: ActionItem[] }
/** story 5242 — a `form` block: input fields in ONE card, sent once as `values` ({field id: value}); server `chat_blocks.py` `_normalize_form` (1..10 fields · text · date · check · multi · slider) */
interface FormFieldBase { id: string; label: string; hint?: string; required?: boolean }
export interface FormTextField extends FormFieldBase { kind: 'text'; maxLength: number; multiline?: boolean }
export interface FormDateField extends FormFieldBase { kind: 'date'; mode: 'date' | 'datetime'; min?: string; max?: string }
export interface FormCheckField extends FormFieldBase { kind: 'check' }
export interface FormMultiField extends FormFieldBase { kind: 'multi'; options: Array<{ value: string; label: string }>; min?: number; max?: number }
export interface FormSliderField extends FormFieldBase { kind: 'slider'; min: number; max: number; step: number; default?: number }
export type FormField = FormTextField | FormDateField | FormCheckField | FormMultiField | FormSliderField;
export interface FormBlock { type: 'form'; index: number; title?: string; submitLabel?: string; fields: FormField[] }
export type AnswerBlock = ChoicesBlock | ActionsBlock | FormBlock;

export type ChatBlock = HeaderBlock | TextBlock | FieldsBlock | DividerBlock | ContextBlock | RefBlock | ProgressBlock | TableBlock | StatusBlock | StatBlock | StepsBlock | ChecklistBlock | CodeBlock | DetailsBlock | NextBlock | ChartBlock | ChoicesBlock | ActionsBlock | FormBlock;
export const BLOCK_TYPES = ['header', 'text', 'fields', 'divider', 'context', 'ref', 'progress', 'table', 'status', 'stat', 'steps', 'checklist', 'code', 'details', 'next', 'chart', 'choices', 'actions', 'form'] as const;

// ── story 5066 (K5) — the v2 blocks (the card catalogue's materials). `BLOCK_TYPES` above is the server's list (services/chat_blocks.py keeps the same one — a test holds the two equal): v1 + the eight v2 types the server checks.
// `image` · `links` (an address in a block) and the K2 pictures of the mock (actions · choices · input) are drawn by the mock only; story 5062 (K2) made the real `choices` · `actions` (below) — pressable, answered by the server.
export type StateWord = 'working' | 'waiting' | 'done' | 'blocked' | 'failed';
export const STATE_WORDS: readonly StateWord[] = ['working', 'waiting', 'done', 'blocked', 'failed'];
export type StepState = 'done' | 'active' | 'pending' | 'failed';
export const STEP_STATES: readonly StepState[] = ['done', 'active', 'pending', 'failed'];
export type CheckState = 'pass' | 'fail' | 'wait';
export const CHECK_STATES: readonly CheckState[] = ['pass', 'fail', 'wait'];
export type DeltaDir = 'up' | 'down' | 'flat';
export const DELTA_DIRS: readonly DeltaDir[] = ['up', 'down', 'flat'];
export type ChartKind = 'bar' | 'line';
export const CHART_KINDS: readonly ChartKind[] = ['bar', 'line'];
export interface Delta { dir: DeltaDir; text: string; good?: boolean }

export interface StatusBlock { type: 'status'; state: StateWord; text?: string }
export interface StatBlock { type: 'stat'; items: Array<{ label: string; value: string; unit?: string; delta?: Delta }> }
export interface StepsBlock { type: 'steps'; items: Array<{ label: string; state: StepState; time?: string }> }
export interface ChecklistBlock { type: 'checklist'; items: Array<{ label: string; state: CheckState; note?: string }> }
export interface CodeBlock { type: 'code'; text: string; title?: string }
export interface DetailsBlock { type: 'details'; summary?: string; text: string; open?: boolean }
export interface ImageBlock { type: 'image'; images: Array<{ src: string; alt: string; caption?: string }> }
export interface LinksBlock { type: 'links'; items: Array<{ label: string; kind: 'pr' | 'file' | 'link' | 'doc'; meta?: string }> }
export interface NextBlock { type: 'next'; text: string; who?: string }
export interface ChartBlock { type: 'chart'; kind: ChartKind; labels: string[]; series: Array<{ name: string; points: number[] }> }
// the K2 pictures (the answer is K2 · input comes after K2): only the places where the buttons / fields stand
export interface MockActionsBlock { type: 'actions'; items: Array<{ label: string; tone?: 'primary' | 'danger' }> }
export interface MockChoiceListBlock { type: 'choices'; options: Array<{ label: string; hint?: string; recommended?: boolean; votes?: number }>; total?: number }
export interface InputBlock { type: 'input'; label: string; kind: 'text' | 'date' | 'choice'; placeholder?: string }
/** what the MOCK draws: the server's list + the pictures the server does not take yet */
/** (the REAL `actions` · `choices` — story 5062 K2 — are in `ChatBlock`; the mock's own pictures of them keep their own types and are the only ones this union lets through) */
export type ChatBlockV2 = Exclude<ChatBlock, { type: 'actions' | 'choices' }> | ChoicesBlock | ActionsBlock | ImageBlock | LinksBlock | MockActionsBlock | MockChoiceListBlock | InputBlock;

/** the REAL pressable blocks (they carry the place `index` in the stored list) — not the mock's pictures of them */
export function isAnswerBlock(b: ChatBlockV2): b is AnswerBlock {
  return (b.type === 'choices' || b.type === 'actions' || b.type === 'form') && typeof (b as { index?: unknown }).index === 'number';
}
