import { describe, expect, it } from 'vitest';
import { buildChatReturnToken, parseChatReturnToken, withChatReturn } from './chat-return-href';

const ROOM = '32b8cff9-de06-49eb-a4e1-4f328f502bea';
const MSG = 'a7a651c5-bb41-40d8-bd35-12e58bae0a3d';

describe('story 5065 — the way back to the chat (a token of ids, not an address)', () => {
  it('builds the token of the room and of the line; a bad id invents nothing', () => {
    expect(buildChatReturnToken(ROOM, MSG)).toBe(`${ROOM}.${MSG}`);
    expect(buildChatReturnToken(ROOM)).toBe(ROOM);
    expect(buildChatReturnToken('not-a-room', MSG)).toBeNull();
    expect(buildChatReturnToken(ROOM, 'not-a-line')).toBe(ROOM);
  });

  it('⭐reads ONLY the exact token shape — never a path, host, scheme or an extra part (no open redirect)', () => {
    expect(parseChatReturnToken(`${ROOM}.${MSG}`)).toEqual({ roomId: ROOM, messageId: MSG });
    expect(parseChatReturnToken(ROOM)).toEqual({ roomId: ROOM, messageId: null });
    for (const bad of [
      `/chats/${ROOM}`, `/chats/${ROOM}?messageId=${MSG}`, 'https://evil.example/' + ROOM, '//evil.example', 'javascript:alert(1)', `${ROOM}.${MSG}.x`, `${ROOM}.x`, `${ROOM}/../x`, `${ROOM}?x=1`, `${ROOM}#f`, ` ${ROOM}`, `${ROOM} `, '', null, undefined, 42,
    ]) expect(parseChatReturnToken(bad as never), String(bad)).toBeNull();
  });

  it('adds from= to a path with or without a query, keeping an anchor; no token leaves the href alone', () => {
    const token = `${ROOM}.${MSG}`;
    expect(withChatReturn('/artifacts/a1', token)).toBe(`/artifacts/a1?from=${encodeURIComponent(token)}`);
    expect(withChatReturn('/artifacts/a1?p=p1', token)).toBe(`/artifacts/a1?p=p1&from=${encodeURIComponent(token)}`);
    expect(withChatReturn('/artifacts/a1#x', token)).toBe(`/artifacts/a1?from=${encodeURIComponent(token)}#x`);
    expect(withChatReturn('/artifacts/a1', null)).toBe('/artifacts/a1');
  });

  it('what is written is what is read back', () => {
    const token = buildChatReturnToken(ROOM, MSG)!;
    const url = new URL(withChatReturn('/artifacts/a1?p=p1', token), 'http://x');
    expect(parseChatReturnToken(url.searchParams.get('from'))).toEqual({ roomId: ROOM, messageId: MSG });
  });
});
