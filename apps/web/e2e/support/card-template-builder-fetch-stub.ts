// story 5064 (K4 · W2) — a stand-in for `fetchWithAuth` in the still-picture harness: the server's answers for the builder's calls, by scenario (the URL hash: #n new · #e edit · #r refused save · #m not an admin).
const scenario = () => (typeof location !== 'undefined' ? location.hash.replace('#', '') : 'n');
const CARD_ALL = [
  { type: 'header', text: 'v1.2 릴리스' }, { type: 'status', state: 'done' }, { type: 'text', text: '이유: 고객 요청이 가장 많았어요' },
  { type: 'progress', items: [{ label: 'API 정리', status: 'done' }, { label: '화면 연결', status: 'active', percent: 60 }, { label: '문서', status: 'pending' }] },
];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
export async function fetchWithAuth(url: string, init?: RequestInit): Promise<Response> {
  if (url === '/api/chat-presets/preview') {
    const body = JSON.parse(String(init?.body ?? '{}')) as { values?: unknown };
    return json(200, { data: { blocks: body.values ? [CARD_ALL[0]] : CARD_ALL } });
  }
  if (init?.method === 'PUT' || init?.method === 'POST') {
    if (scenario() === 'r') return json(422, { detail: "blocks[1]: text is longer than 2000 characters" });
    return json(200, { data: { name: 'org.release_note' } });
  }
  return json(200, { data: [] });
}
