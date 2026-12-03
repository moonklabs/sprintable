// story 5059 (B1) — the source pin of the one place a room is opened: the chat view registers its own send in the palette's context (as long as the room is open), so ⌘K's «방에 띄우기» exists only inside a room.
// Its own node-environment file: the file is read by a path from THIS file (not the working directory — CI runs vitest from the repository root, a developer from apps/web).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('the chat view registers its send for the palette (story 5059 B1)', () => {
  it('registers its own send for as long as the room is open', () => {
    const src = readFileSync(fileURLToPath(new URL('../chat/chat-view.tsx', import.meta.url)), 'utf8');
    expect(src).toMatch(/useRegisterRoomSend\(sendOne\)/);
    expect(src).toMatch(/const sendOne = useCallback\(\(content: string\) => handleSend\(content\), \[handleSend\]\)/);
  });
});
