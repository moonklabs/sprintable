import { describe, expect, it } from 'vitest';
import { highlightParts } from './room-search-highlight';

describe('story 5060 — highlightParts', () => {
  it('marks every match of a Korean partial word and the parts put together are the text', () => {
    const parts = highlightParts('배포 확인했고 다시 확인', '확인');
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['확인', '확인']);
    expect(parts.map((p) => p.text).join('')).toBe('배포 확인했고 다시 확인');
  });

  it('is case-insensitive and keeps the text\'s own letters', () => {
    const parts = highlightParts('Release NOTES and notes', 'notes');
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['NOTES', 'notes']);
  });

  it('treats the word as plain text — regex characters mean themselves', () => {
    expect(highlightParts('100% (done) a.b', '(done)').filter((p) => p.hit).map((p) => p.text)).toEqual(['(done)']);
    expect(highlightParts('a.b axb', 'a.b').filter((p) => p.hit).map((p) => p.text)).toEqual(['a.b']);
    expect(highlightParts('x + y', '+').filter((p) => p.hit).map((p) => p.text)).toEqual(['+']);
  });

  it('an empty word or an empty text marks nothing', () => {
    expect(highlightParts('abc', '  ')).toEqual([{ text: 'abc', hit: false }]);
    expect(highlightParts('', 'a')).toEqual([]);
    expect(highlightParts('abc', 'zzz')).toEqual([{ text: 'abc', hit: false }]);
  });

  it('handles letters outside the basic plane', () => {
    const parts = highlightParts('좋아요 😀 확인 😀', '😀');
    expect(parts.filter((p) => p.hit)).toHaveLength(2);
    expect(parts.map((p) => p.text).join('')).toBe('좋아요 😀 확인 😀');
  });
});
