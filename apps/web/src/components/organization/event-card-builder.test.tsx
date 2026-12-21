// @vitest-environment jsdom
//
// story 5074 (K4b) (c) — the event card builder screen: a card shape built with blocks, the button's target list, the preview. (The model and the rules are tested against the server's own gate in lib/event-card-builder.test.ts.)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import koMessages from '../../../messages/ko.json';
import { EventCardBuilder } from './event-card-builder';
import { EventBlockCard } from '@/components/chat/event-block-card';
import type { TargetDef } from '@/lib/event-card-builder';

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
vi.mock('@/app/dashboard/dashboard-shell', () => ({ useDashboardContext: () => useDashboardContextMock() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const T = koMessages.eventCardBuilder;

const SCHEMA = JSON.stringify({ type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' } }, required: ['stage', 'owner'], additionalProperties: false });
const def = (key: string, schema: Record<string, unknown>, extra: Partial<TargetDef> = {}): TargetDef => ({ key, name: null, org_id: 'o1', enabled: true, payload_schema: schema, ...extra });
const DEFS: TargetDef[] = [
  def('org.acme.ok', { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' } }, required: ['stage'], additionalProperties: false }, { name: '승인됨' }),
  def('org.acme.needs-note', { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' }, note: { type: 'string' } }, required: ['stage', 'note'], additionalProperties: false }, { name: '메모 필요' }),
  def('org.acme.pattern', { type: 'object', properties: { stage: { type: 'string', pattern: '^[a-z]+$' }, owner: { type: 'string' } }, required: ['stage'], additionalProperties: false }, { name: '패턴' }),
  def('org.acme.off', { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' } }, required: ['stage'], additionalProperties: false }, { name: '꺼진 것', enabled: false }),
  def('preset.default', { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' } }, required: ['stage'], additionalProperties: false }, { name: '기본 이벤트', org_id: null }),
];

let container: HTMLDivElement; let root: Root;
const changes: string[] = [];
const showJson = vi.fn();
beforeEach(() => { useDashboardContextMock.mockReturnValue({ currentMemberType: 'human', role: 'admin', orgId: 'org-1' }); container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); changes.length = 0; showJson.mockClear(); });
afterEach(async () => { await act(async () => { root.unmount(); }); container.remove(); });

function Host({ initial, defs = DEFS, schema = SCHEMA, bind }: { initial: string; defs?: TargetDef[]; schema?: string; /** hands the test the text setter (the JSON view changing the text from outside) */ bind?: (set: (v: string) => void) => void }) {
  const [text, setText] = useState(initial);
  useEffect(() => { bind?.(setText); }, [bind]);
  return <EventCardBuilder value={text} onChange={(v) => { changes.push(v); setText(v); }} payloadSchemaText={schema} definitions={defs} onShowJson={showJson} />;
}
async function draw(initial: string, extra: Partial<Parameters<typeof Host>[0]> = {}) {
  await act(async () => { root.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><Host initial={initial} {...extra} /></NextIntlClientProvider>); });
}
const q = (sel: string) => container.querySelector(sel) as HTMLElement | null;
const byText = (text: string, scope: ParentNode = container) => Array.from(scope.querySelectorAll('button')).find((b) => (b.textContent ?? '').includes(text)) as HTMLButtonElement | undefined;
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const lastTemplate = () => JSON.parse(changes[changes.length - 1]!) as { blocks: Record<string, unknown>[] };
const OLD = JSON.stringify({ blocks: [{ type: 'header', text: '**{{payload.stage}}**' }, { type: 'fields', fields: [{ label: '단계', value: '{{payload.stage}}' }, { label: '담당', value: '{{payload.owner}}', optional: true }] }, { type: 'actions', actions: [{ label: '승인', action: 'publish', definition_key: 'org.acme.ok', auth: { human_only: true, role: ['pm'] } }] }] }, null, 2);

describe('the event card builder', () => {
  it('⭐an old definition opens and shows its blocks — and nothing is written until the person edits (the dialog keeps the original text)', async () => {
    await draw(OLD);
    expect(container.querySelectorAll('[data-block-id]').length).toBe(3);
    expect(changes).toEqual([]);
    expect(q('[data-testid="event-card-preview"]')).not.toBeNull();
  });

  it('empty → a block from the palette is added, written as the template the server takes; a typed `{{payload.stage}}` becomes a variable chip', async () => {
    await draw('');
    expect(container.textContent).toContain(T.emptyHint);
    await act(async () => { byText(T.blockHeader)!.click(); });
    expect(lastTemplate()).toEqual({ blocks: [{ type: 'header', text: '' }] });
    const input = container.querySelector(`input[aria-label="${T.headerField}"]`) as HTMLInputElement;
    await typeInto(input, '새 단계 {{payload.stage}}');
    expect(lastTemplate().blocks[0]).toEqual({ type: 'header', text: '새 단계 {{payload.stage}}' });
    // the typed `{{payload.stage}}` is a variable CHIP (its remove button exists) — not text that only looks like one (the variable list's <option> says «payload.stage» too, so the words alone prove nothing)
    expect(container.querySelector('button[aria-label="변수 payload.stage 빼기"]')).not.toBeNull();
  });

  it('a shape the blocks cannot show (an unknown top-level key) is left alone, with a way to the JSON view', async () => {
    await draw('{"blocks": [], "version": 2}');
    expect(container.textContent).toContain(T.unreadableTitle);
    await act(async () => { byText(T.showJson)!.click(); });
    expect(showJson).toHaveBeenCalledTimes(1);
    expect(changes).toEqual([]);
  });

  it('a block the builder does not know stays as it was (raw) while the rest is edited', async () => {
    const withRaw = JSON.stringify({ blocks: [{ type: 'divider' }, { type: 'text', text: '글' }] });
    await draw(withRaw);
    const input = container.querySelector(`textarea[aria-label="${T.textField}"], input[aria-label="${T.textField}"]`) as HTMLInputElement;
    await typeInto(input, '글!');
    expect(lastTemplate().blocks).toEqual([{ type: 'divider' }, { type: 'text', text: '글!' }]);
  });

  it('the text changed from OUTSIDE (the JSON view) is read again', async () => {
    let setOutside: ((v: string) => void) | undefined;
    await draw('', { bind: (set) => { setOutside = set; } });
    expect(container.querySelectorAll('[data-block-id]').length).toBe(0);
    await act(async () => { setOutside!(JSON.stringify({ blocks: [{ type: 'text', text: '밖에서 고침' }] })); });
    expect(container.querySelectorAll('[data-block-id]').length).toBe(1);
    expect(changes).toEqual([]); // (reading is not an edit)
  });

  it('the server\'s own words before the save: an empty text · a field of the event that does not exist', async () => {
    await draw(JSON.stringify({ blocks: [{ type: 'text', text: '' }, { type: 'text', text: '{{payload.nope}}' }] }));
    const issues = q('[data-testid="event-card-issues"]')!.textContent!;
    expect(issues).toContain('1번째 블록: 글이 비어 있어요');
    expect(issues).toContain('2번째 블록: 이 이벤트에 없는 칸을 쓰고 있어요 — nope');
  });

  it('⭐the button\'s target list: all of them shown · what can be picked, what only may work, what is dimmed with its reason · the defaults in their own group', async () => {
    await draw(OLD);
    const trigger = container.querySelector('[data-testid="action-row-0"] button[aria-label^="내보낼 이벤트"]') as HTMLButtonElement;
    await act(async () => { trigger.click(); });
    const menu = document.body;
    const item = (key: string) => menu.querySelector(`[data-testid="target-${key}"]`) as HTMLElement;
    expect(menu.textContent).toContain(T.groupOrg);
    expect(menu.textContent).toContain(T.groupPlatform);
    for (const k of ['org.acme.ok', 'org.acme.needs-note', 'org.acme.pattern', 'org.acme.off', 'preset.default']) expect(item(k), k).not.toBeNull(); // (none dropped)
    expect(item('org.acme.ok').hasAttribute('data-disabled')).toBe(false);
    expect(item('org.acme.pattern').hasAttribute('data-disabled')).toBe(false);
    expect(item('org.acme.pattern').textContent).toContain(T.targetMayRefuse);
    expect(item('org.acme.needs-note').hasAttribute('data-disabled')).toBe(true);
    expect(item('org.acme.needs-note').textContent).toContain('이 이벤트는 note 칸을 꼭 받는데, 이 카드에는 그 칸이 없어요');
    expect(item('org.acme.off').hasAttribute('data-disabled')).toBe(true);
    expect(item('org.acme.off').textContent).toContain(T.whyDisabled);
    // the order: what can be picked first
    const order = Array.from(menu.querySelectorAll('[data-testid^="target-org."]')).map((e) => e.getAttribute('data-testid'));
    expect(order).toEqual(['target-org.acme.ok', 'target-org.acme.pattern', 'target-org.acme.off', 'target-org.acme.needs-note']); // (the dimmed last, by name: 꺼진 것 · 메모 필요)
    // picking one writes its key
    await act(async () => { item('preset.default').click(); });
    expect(lastTemplate().blocks[2]).toEqual({ type: 'actions', actions: [{ label: '승인', action: 'publish', definition_key: 'preset.default', auth: { human_only: true, role: ['pm'] } }] });
  });

  it('⭐a key already chosen that no longer fits: a line, never a block on the save', async () => {
    const stale = JSON.stringify({ blocks: [{ type: 'actions', actions: [{ label: '메모', action: 'publish', definition_key: 'org.acme.needs-note' }, { label: '꺼짐', action: 'publish', definition_key: 'org.acme.off' }, { label: '없음', action: 'publish', definition_key: 'org.gone' }, { label: '패턴', action: 'publish', definition_key: 'org.acme.pattern' }, { label: '됨', action: 'publish', definition_key: 'org.acme.ok' }] }] });
    await draw(stale);
    const warn = (i: number) => q(`[data-testid="action-warning-${i}"]`)?.textContent ?? null;
    expect(warn(0)).toContain('이 카드의 칸이 이 이벤트와 맞지 않아요');
    expect(warn(0)).toContain('note');
    expect(warn(1)).toContain(T.chosenDisabled);
    expect(warn(2)).toContain(T.chosenUnknown);
    expect(warn(3)).toContain(T.targetMayRefuse);
    expect(warn(4)).toBeNull();
    expect(changes).toEqual([]);
  });

  it('⭐the SAME key in this organisation and the platform: the covered default row is dimmed with its reason · the warning reads the key as the server does (the organisation\'s own first, whatever the order of the list)', async () => {
    const NEEDS = { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' }, note: { type: 'string' } }, required: ['stage', 'note'], additionalProperties: false };
    const FITS = { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' } }, required: ['stage'], additionalProperties: false };
    // (the platform row is listed FIRST and would fit — the organisation's own row of the same key is the one a press uses, and it does not fit)
    const defs: TargetDef[] = [def('k.same', FITS, { name: '기본 쪽 이름', org_id: null }), def('k.same', NEEDS, { name: '조직 쪽 이름' })];
    await draw(JSON.stringify({ blocks: [{ type: 'actions', actions: [{ label: '확인', action: 'publish', definition_key: 'k.same' }] }] }), { defs });
    expect(q('[data-testid="action-warning-0"]')!.textContent).toContain('이 카드의 칸이 이 이벤트와 맞지 않아요');
    await act(async () => { (container.querySelector('[data-testid="action-row-0"] button[aria-label^="내보낼 이벤트"]') as HTMLButtonElement).click(); });
    const rows = Array.from(document.body.querySelectorAll('[data-testid="target-k.same"]')) as HTMLElement[];
    expect(rows.length).toBe(2); // (both are shown — nothing is hidden)
    const platformRow = rows.find((r) => r.textContent!.includes('기본 쪽 이름'))!;
    const orgRow = rows.find((r) => r.textContent!.includes('조직 쪽 이름'))!;
    expect(platformRow.hasAttribute('data-disabled')).toBe(true);
    expect(platformRow.textContent).toContain(T.whyShadowed);
    expect(orgRow.hasAttribute('data-disabled')).toBe(true); // (it is the one used — and it does not fit)
    expect(orgRow.textContent).toContain('이 이벤트는 note 칸을 꼭 받는데');
  });

  it('⭐the picker button names the definition a press REALLY uses: an organisation event that is off lets the platform one of the same key through — its name, not the off row\'s', async () => {
    const FITS = { type: 'object', properties: { stage: { type: 'string' }, owner: { type: 'string' } }, required: ['stage'], additionalProperties: false };
    const defs: TargetDef[] = [def('k.same', FITS, { name: 'A 조직 것(꺼짐)', enabled: false }), def('k.same', FITS, { name: 'Z 기본 것', org_id: null })];
    await draw(JSON.stringify({ blocks: [{ type: 'actions', actions: [{ label: '확인', action: 'publish', definition_key: 'k.same' }] }] }), { defs });
    const trigger = container.querySelector('[data-testid="action-row-0"] button[aria-label^="내보낼 이벤트"]') as HTMLButtonElement;
    expect(trigger.textContent).toContain('Z 기본 것');
    expect(trigger.textContent).not.toContain('A 조직 것');
    expect(q('[data-testid="action-warning-0"]')).toBeNull(); // (the platform one fits — the off row does not speak for the key)
  });

  it('⭐PARITY — the preview says what the CHAT card says for the same template and the same example values (a later header · bold · an optional line left out · a marker for what is not given · the button names)', async () => {
    const template = { blocks: [
      { type: 'header', text: '**{{payload.stage}}** 단계에 들어왔어요' },
      { type: 'text', text: '담당은 {{payload.owner}} · 번역 {{t.greeting}}' },
      { type: 'header', text: '뒤에 오는 제목' },
      { type: 'fields', fields: [{ label: '단계', value: '{{payload.stage}}' }, { label: '메모', value: '{{payload.note}}', optional: true }, { label: '대상', value: '{{ref.work_item}}' }] },
      { type: 'actions', actions: [{ label: '승인', action: 'publish', definition_key: 'org.acme.ok' }, { label: '반려', action: 'publish', definition_key: 'org.acme.off' }] },
    ] };
    await draw(JSON.stringify(template));
    const previewBox = q('[data-testid="event-card-preview"]')!;
    const previewText = (previewBox.textContent ?? '').replace(T.previewTitle, '').replace(T.previewNote, '').replace(/\s+/g, ' ').trim();
    const chat = document.createElement('div'); document.body.appendChild(chat);
    const chatRoot = createRoot(chat);
    try {
      await act(async () => {
        chatRoot.render(<NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul"><EventBlockCard template={template as never} payload={{ stage: 'stage', owner: 'owner' }} definition={null} refs={{ work_item: 'work_item' } as never} /></NextIntlClientProvider>);
      });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      const chatText = (chat.textContent ?? '').replace(/\s+/g, ' ').trim();
      expect(previewText).toBe(chatText);
      expect(previewBox.querySelectorAll('strong').length).toBe(chat.querySelectorAll('strong').length);
      expect(previewBox.querySelectorAll('em').length).toBe(chat.querySelectorAll('em').length);
      expect(previewText).toContain('뒤에 오는 제목'); // (the chat card keeps a later header as a bold line — it is not left out)
    } finally { await act(async () => { chatRoot.unmount(); }); chat.remove(); }
  });

  it('⭐the roles of a button are saved AT ONCE (a window closed with Esc keeps what was typed) and the text stays as typed — a comma at the end is not cut away', async () => {
    await draw(JSON.stringify({ blocks: [{ type: 'actions', actions: [{ label: '승인', action: 'publish', definition_key: 'org.acme.ok' }] }] }));
    const roles = () => container.querySelector(`input[aria-label="${T.actionRoles}"]`) as HTMLInputElement;
    await typeInto(roles(), 'pm,');
    expect(lastTemplate().blocks[0]).toEqual({ type: 'actions', actions: [{ label: '승인', action: 'publish', definition_key: 'org.acme.ok', auth: { role: ['pm'] } }] });
    expect(roles().value).toBe('pm,'); // (the person is still writing the next role)
    await typeInto(roles(), 'pm, qa');
    expect(lastTemplate().blocks[0]).toEqual({ type: 'actions', actions: [{ label: '승인', action: 'publish', definition_key: 'org.acme.ok', auth: { role: ['pm', 'qa'] } }] });
    expect(roles().value).toBe('pm, qa');
  });

  it('a removed row never shows its neighbour\'s roles', async () => {
    await draw(JSON.stringify({ blocks: [{ type: 'actions', actions: [{ label: '하나', action: 'publish', definition_key: 'org.acme.ok', auth: { role: ['pm'] } }, { label: '둘', action: 'publish', definition_key: 'org.acme.ok', auth: { role: ['qa'] } }] }] }));
    const all = () => Array.from(container.querySelectorAll(`input[aria-label="${T.actionRoles}"]`)) as HTMLInputElement[];
    expect(all().map((i) => i.value)).toEqual(['pm', 'qa']);
    await act(async () => { (container.querySelector('button[aria-label="1번째 단추 삭제"]') as HTMLButtonElement).click(); });
    expect(all().map((i) => i.value)).toEqual(['qa']);
  });

  it('⭐the preview draws its words like the chat card: **bold** is bold (not two asterisks) · a missing value is marked', async () => {
    await draw(JSON.stringify({ blocks: [{ type: 'header', text: '**{{payload.stage}}** 단계' }, { type: 'text', text: '번역 {{t.greeting}}' }] }));
    const preview = q('[data-testid="event-card-preview"]')!;
    expect(preview.textContent).not.toContain('**');
    expect(preview.querySelector('strong')?.textContent).toBe('stage'); // (the example value of the field: its name)
    expect(preview.querySelector('em')?.textContent).toContain('missing'); // (an argument that is not given is marked, never invented)
  });

  it('⭐the preview\'s buttons do nothing — the chat card publishes an event on a press, a preview must never', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    try {
      await draw(OLD);
      const buttons = Array.from(q('[data-testid="event-card-preview"]')!.querySelectorAll('button'));
      expect(buttons.length).toBeGreaterThan(0);
      await act(async () => { for (const b of buttons) b.click(); });
      expect(fetched).not.toHaveBeenCalled();
      expect(changes).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  it('removing a block can be taken back (the canvas\'s own hands, without the page\'s guards)', async () => {
    await draw(OLD);
    const del = container.querySelector('[data-testid="builder-block-1"] button[aria-label$="삭제"]') as HTMLButtonElement;
    await act(async () => { del.click(); });
    expect(container.querySelectorAll('[data-block-id]').length).toBe(2);
    await act(async () => { byText('되돌리기')!.click(); });
    expect(container.querySelectorAll('[data-block-id]').length).toBe(3);
    expect(document.body.textContent).not.toContain(koMessages.cardTemplates.leaveTitle);
  });

  it('⭐inside the dialog the PAGE\'s guards stay out: after an edit closing the tab is not stopped · an in-app link is not caught · ⌘S is not taken (the dialog has its own save)', async () => {
    await draw(OLD);
    await act(async () => { (container.querySelector('[data-testid="builder-block-1"] button[aria-label$="삭제"]') as HTMLButtonElement).click(); });
    expect(changes.length).toBeGreaterThan(0);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    const a = document.createElement('a'); a.href = '/somewhere-else'; container.appendChild(a);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    a.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    const save = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    window.dispatchEvent(save);
    expect(save.defaultPrevented).toBe(false);
  });

  it('«leave this line out when the value is missing» is offered only when the value is ONE variable (the server ignores it otherwise)', async () => {
    await draw(JSON.stringify({ blocks: [{ type: 'fields', fields: [{ label: '담당', value: '{{payload.owner}}' }, { label: '설명', value: '담당은 {{payload.owner}}' }] }] }));
    const boxes = Array.from(container.querySelectorAll('[data-testid^="field-row-"] [role="checkbox"]')) as HTMLElement[];
    expect(boxes.length).toBe(2);
    expect(boxes[0]!.hasAttribute('data-disabled')).toBe(false);
    expect(boxes[1]!.hasAttribute('data-disabled')).toBe(true);
    expect(container.textContent).toContain(T.fieldOptionalNeedsVariable);
  });
});
