// @vitest-environment jsdom
//
// A `presence` frame that names what changed is applied to the snapshot — no ask of /team-presence. Asking the whole list again on every frame was one request per
// frame per open tab: with 20 agents and 100 people on one server, 51 of the people's 63 requests/s (docs/agent-activity-ui-slowdown-2026-12.md).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RealtimeProvider } from '@/components/realtime-provider';
import { presenceChangesOf, useTeamPresence, withPresenceChanges, type TeamPresenceItem } from './use-team-presence';

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  listeners: Record<string, Array<(e?: unknown) => void>> = {};
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;
  constructor(public url: string, _opts?: unknown) { FakeEventSource.instances.push(this); }
  addEventListener(type: string, cb: (e?: unknown) => void) { (this.listeners[type] ??= []).push(cb); }
  close() {}
  emit(type: string, data: unknown) {
    for (const cb of this.listeners[type] ?? []) cb({ data: JSON.stringify(data), lastEventId: '' });
  }
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const agent = (id: string, over: Partial<TeamPresenceItem> = {}): TeamPresenceItem => ({ member_id: id, name: id, presence_status: 'online', working: false, ...over });

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let shown: TeamPresenceItem[] = [];

function Inner() {
  const items = useTeamPresence(true);
  useEffect(() => { shown = items; });
  return null;
}

beforeEach(() => {
  FakeEventSource.instances = [];
  shown = [];
  (globalThis as unknown as { EventSource: typeof FakeEventSource }).EventSource = FakeEventSource;
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ data: [agent('a1'), agent('a2', { presence_status: 'offline' })] }) }));
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mounted(): Promise<FakeEventSource> {
  await act(async () => {
    root.render(<RealtimeProvider currentTeamMemberId="m1"><Inner /></RealtimeProvider>);
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(fetchMock).toHaveBeenCalledTimes(1); // the snapshot on mount
  return FakeEventSource.instances[0]!;
}

describe('useTeamPresence — a frame that names what changed', () => {
  it('is applied to the snapshot without asking the whole list again', async () => {
    const es = await mounted();
    await act(async () => {
      es.emit('presence', { changes: [{ member_id: 'a1', working: true }, { member_id: 'a2', presence_status: 'online' }] });
      await new Promise((r) => setTimeout(r, 350)); // past the debounce window: nothing was scheduled
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(shown.find((i) => i.member_id === 'a1')?.working).toBe(true);
    expect(shown.find((i) => i.member_id === 'a2')?.presence_status).toBe('online');
  });

  it('asks the whole list when it names someone the snapshot does not hold (an agent added since)', async () => {
    const es = await mounted();
    await act(async () => {
      es.emit('presence', { changes: [{ member_id: 'new-agent', presence_status: 'online' }] });
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a frame without changes (an older server) still asks the whole list', async () => {
    const es = await mounted();
    await act(async () => {
      es.emit('presence', {});
      await new Promise((r) => setTimeout(r, 350));
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('presenceChangesOf / withPresenceChanges', () => {
  it('reads only a non-empty list of changes that each name a member', () => {
    expect(presenceChangesOf('{}')).toBeNull();
    expect(presenceChangesOf('{"changes": []}')).toBeNull();
    expect(presenceChangesOf('{"changes": [{"working": true}]}')).toBeNull();
    expect(presenceChangesOf('not json')).toBeNull();
    expect(presenceChangesOf('{"changes": [{"member_id": "a1", "working": true}]}')).toEqual([{ member_id: 'a1', working: true }]);
  });

  it('changes only the fields a change names, and keeps the list it was given when nothing applies', () => {
    const items = [agent('a1', { active_story: { id: 's', title: 't', status: 'x' } }), agent('a2')];
    const next = withPresenceChanges(items, [{ member_id: 'a1', working: true }])!;
    expect(next[0]).toEqual({ ...items[0], working: true }); // active_story (the caller's projects only) is untouched
    expect(next[1]).toBe(items[1]);
    expect(items[0]!.working).toBe(false); // the snapshot given is not mutated
    expect(withPresenceChanges(items, [{ member_id: 'gone', working: true }])).toBeNull();
  });
});
