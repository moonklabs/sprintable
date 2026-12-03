// story 5091 — a link group the progress card already shows is drawn once (the card stays · the group goes) — only when EVERY object of the group is among the card's pointers.
import { describe, expect, it } from 'vitest';
import { dropGroupsCoveredByCard, type MessageSegment } from './message-segments';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const group = (entityType: string, ids: number[]): MessageSegment => ({ kind: 'group', entityType, refs: ids.map((n) => ({ entityId: U(n), label: `링크 ${n}` })) });
const text = (t: string): MessageSegment => ({ kind: 'text', text: t });
const card = (kind: string, ids: number[]) => ids.map((n) => ({ kind, ref: U(n) }));

describe('dropGroupsCoveredByCard', () => {
  it('drops a group whose every object is among the card pointers (the same kind and id)', () => {
    expect(dropGroupsCoveredByCard([group('story', [1, 2, 3, 4])], card('story', [1, 2, 3, 4]))).toEqual([]);
  });
  it('drops it when the card holds MORE than the group (the group is a subset)', () => {
    expect(dropGroupsCoveredByCard([group('story', [1, 2])], card('story', [1, 2, 3, 4]))).toEqual([]);
  });
  it('keeps the group when ONE object of it is not on the card (a partial overlap draws both)', () => {
    const seg = [group('story', [1, 2, 3, 4])];
    expect(dropGroupsCoveredByCard(seg, card('story', [1, 2, 3]))).toEqual(seg);
  });
  it('keeps it when the card is not drawn (null or no pointers) — a message without a card is as it was', () => {
    const seg = [group('story', [1, 2])];
    expect(dropGroupsCoveredByCard(seg, null)).toEqual(seg);
    expect(dropGroupsCoveredByCard(seg, undefined)).toEqual(seg);
    expect(dropGroupsCoveredByCard(seg, [])).toEqual(seg);
  });
  it('compares the KIND too: a story group is not covered by task pointers with the same ids', () => {
    const seg = [group('story', [1, 2])];
    expect(dropGroupsCoveredByCard(seg, card('task', [1, 2]))).toEqual(seg);
  });
  it('compares the KIND of the group too: a DOC group is not covered by story pointers that happen to share its ids', () => {
    const seg = [group('doc', [1, 2])];
    expect(dropGroupsCoveredByCard(seg, card('story', [1, 2]))).toEqual(seg);
  });
  it('compares ids without regard to letter case and leaves the text segments alone', () => {
    // (an id with LETTERS — a digits-only id would not change under toUpperCase and the case would prove nothing)
    const id = 'abcdef01-aaaa-4bbb-8ccc-dddddddddddd';
    const seg: MessageSegment = { kind: 'group', entityType: 'Story', refs: [{ entityId: id, label: '링크 a' }] };
    expect(dropGroupsCoveredByCard([text('앞말'), seg, text('뒷말')], [{ kind: 'story', ref: id.toUpperCase() }])).toEqual([text('앞말'), text('뒷말')]);
    expect(dropGroupsCoveredByCard([seg], [{ kind: 'STORY', ref: id }])).toEqual([]);
  });
  it('judges each group on its own (one covered group goes, an uncovered one stays)', () => {
    const a = group('story', [1, 2]); const b = group('doc', [7, 8]);
    expect(dropGroupsCoveredByCard([a, text('x'), b], card('story', [1, 2]))).toEqual([text('x'), b]);
  });
});
