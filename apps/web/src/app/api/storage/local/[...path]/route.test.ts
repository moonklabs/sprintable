import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signLocalObject } from '@/lib/storage/local-sign';

// story dc3d62f4(BE·스토리지·self-host, 부수 MEDIUM 처방) — local PUT 수신 핸들러 신설.
// GET은 이미 살아 있었으나(story #2193 계열) 이 파일 자체에 테스트가 없었다 — PUT 신설과
// 함께 GET도 최소 커버.

const SECRET = 'test-secret';
const CONTAINER = 'sprintable-memo-attachments';
const OBJECT_PATH = 'chat/p1/c1/hello.txt';

describe('/api/storage/local/[...path]', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sp-storage-route-'));
    vi.resetModules();
    vi.stubEnv('STORAGE_PROVIDER', 'local');
    vi.stubEnv('STORAGE_LOCAL_ROOT', root);
    vi.stubEnv('STORAGE_LOCAL_SIGNING_SECRET', SECRET);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  function url(path: string, qs: Record<string, string>) {
    const q = new URLSearchParams(qs).toString();
    return `http://localhost/api/storage/local/${path}?${q}`;
  }

  it('PUT: 유효한 write 서명 → 200 + 파일이 실제로 디스크에 쓰인다', async () => {
    const { PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const sig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, 'PUT');

    const req = new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig }), {
      method: 'PUT',
      body: 'hello from PUT',
    });
    const res = await PUT(req as never, { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) });
    expect(res.status).toBe(200);

    const written = await readFile(join(root, CONTAINER, OBJECT_PATH), 'utf8');
    expect(written).toBe('hello from PUT');
  });

  it('PUT: read(GET) 서명으로는 거부된다(서명 공간 분리 — read capability로 write 불가)', async () => {
    const { PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const readSig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp); // method 기본값 GET

    const req = new Request(
      url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig: readSig }),
      { method: 'PUT', body: 'malicious overwrite attempt' },
    );
    const res = await PUT(req as never, { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) });
    expect(res.status).toBe(403);

    await expect(readFile(join(root, CONTAINER, OBJECT_PATH), 'utf8')).rejects.toThrow();
  });

  it('PUT: 만료된 서명 → 403', async () => {
    const { PUT } = await import('./route');
    const exp = Date.now() - 1_000;
    const sig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, 'PUT');

    const req = new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig }), {
      method: 'PUT',
      body: 'x',
    });
    const res = await PUT(req as never, { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) });
    expect(res.status).toBe(403);
  });

  it('PUT: STORAGE_PROVIDER != local → 404(표면 비노출)', async () => {
    vi.stubEnv('STORAGE_PROVIDER', 'gcs');
    vi.resetModules();
    const { PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const sig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, 'PUT');

    const req = new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig }), {
      method: 'PUT',
      body: 'x',
    });
    const res = await PUT(req as never, { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) });
    expect(res.status).toBe(404);
  });

  it('GET: write(PUT) 서명으로는 거부된다(역방향도 분리 확認)', async () => {
    const { GET } = await import('./route');
    const exp = Date.now() + 60_000;
    const writeSig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, 'PUT');

    const req = new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig: writeSig }));
    const res = await GET(req as never, { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) });
    expect(res.status).toBe(403);
  });

  it('GET → PUT → GET 왕복: 쓴 걸 그대로 읽는다', async () => {
    const { GET, PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const writeSig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, 'PUT');
    const putReq = new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig: writeSig }), {
      method: 'PUT',
      body: 'roundtrip content',
    });
    const putRes = await PUT(putReq as never, { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) });
    expect(putRes.status).toBe(200);

    const readSig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp);
    const getReq = new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig: readSig }));
    const getRes = await GET(getReq as never, { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) });
    expect(getRes.status).toBe(200);
    const body = Buffer.from(await getRes.arrayBuffer()).toString('utf8');
    expect(body).toBe('roundtrip content');
  });

  // story 4860 — the local provider is the ONE path that serves an uploaded file from OUR OWN origin (self-hosting). An upload's type is whatever the uploader declared (a person or
  // an agent can declare text/html or image/svg+xml with a script inside), so this route must never hand it back as that type: a browser that opens it as text/html would run the
  // script in our origin. It answers every object as application/octet-stream (a browser downloads that instead of drawing it — measured in Chromium 2026-11-08: top-level open of an
  // octet-stream response with `inline` started a download and ran nothing). Nothing held this before: the tests above check the status and the body only.
  async function putThenGet(objectPath: string, content: string, readQuery: Record<string, string> = {}) {
    const { GET, PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const params = { params: Promise.resolve({ path: [CONTAINER, ...objectPath.split('/')] }) };
    const writeSig = signLocalObject(SECRET, CONTAINER, objectPath, exp, 'PUT');
    const putRes = await PUT(new Request(url(`${CONTAINER}/${objectPath}`, { exp: String(exp), sig: writeSig }), { method: 'PUT', body: content }) as never, params);
    expect(putRes.status).toBe(200);
    const readSig = signLocalObject(SECRET, CONTAINER, objectPath, exp);
    return GET(new Request(url(`${CONTAINER}/${objectPath}`, { exp: String(exp), sig: readSig, ...readQuery })) as never, params);
  }

  it.each([
    ['page.html', '<!doctype html><script>document.title = "ran"</script>'],
    ['pic.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="document.title = 1"><script>1</script></svg>'],
    ['data.xml', '<?xml version="1.0"?><x/>'],
    ['PAGE.HTML', '<script>1</script>'],
    ['noextension', 'plain'],
    ['dot-at-end.', 'plain'],
    ['.html', '<script>1</script>'],
    ['evil.png.html', '<script>1</script>'],
  ])('GET: %s는 저장된 모양과 상관없이 application/octet-stream으로만 내려간다(우리 출처에서 그려지지 않음)', async (name, content) => {
    const res = await putThenGet(`chat/p1/c1/${name}`, content);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(Buffer.from(await res.arrayBuffer()).toString('utf8')).toBe(content);   // the bytes themselves are untouched
  });

  // story 5170 — on the local disk the type is judged from the file name against an allow list (lib/storage/local-content-type.ts): a picture / PDF / plain text comes back with its
  // own type (it opened as a download before), and anything else stays octet-stream. Bytes untouched; `nosniff` on every signed read.
  it.each([
    ['pic.png', 'image/png'],
    ['pic.PNG', 'image/png'],
    ['photo.jpg', 'image/jpeg'],
    ['photo.jpeg', 'image/jpeg'],
    ['doc.pdf', 'application/pdf'],
    ['note.txt', 'text/plain; charset=utf-8'],
    ['notes.md', 'text/plain; charset=utf-8'],   // markdown goes out as plain text (never text/markdown or html)
    ['clip.mp4', 'video/mp4'],
    ['voice.m4a', 'audio/mp4'],
    ['11111111-2222-3333-4444-555555555555-my_file.v2.png', 'image/png'],
  ])('GET: %s는 자기 형식(%s)으로 내려가고 nosniff가 붙는다', async (name, want) => {
    const res = await putThenGet(`chat/p1/c1/${name}`, 'bytes-xyz');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(want);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer()).toString('utf8')).toBe('bytes-xyz');
  });

  it('GET: 안전 목록 밖 형식에도 nosniff가 붙는다', async () => {
    const res = await putThenGet('chat/p1/c1/page.html', '<script>1</script>');
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it.each([
    ['(없음)', {}, 'inline'],
    ['attachment', { disposition: 'attachment' }, 'attachment'],
    ['inline', { disposition: 'inline' }, 'inline'],
    ['그 밖의 값', { disposition: 'whatever' }, 'inline'],
  ])('GET: disposition=%s → content-disposition %s', async (_label, query, want) => {
    const res = await putThenGet('chat/p1/c1/page.html', '<script>1</script>', query as Record<string, string>);
    expect(res.headers.get('content-disposition')).toBe(want);
  });

  it('GET: 응답은 캐시되지 않는다(private, no-store)', async () => {
    const res = await putThenGet('chat/p1/c1/hello.txt', 'x');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  // ── 5156 — create_only(«이미 있으면 거절») : BE가 PUT-NEW 접두어 + create_only=1로 발급한다 ──
  const putParams = (objectPath: string) => ({ params: Promise.resolve({ path: [CONTAINER, ...objectPath.split('/')] }) });

  it('PUT create_only: 없을 때는 200으로 쓰고, 이미 있으면 412이며 기존 내용이 그대로다', async () => {
    const { PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const sig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, 'PUT_NEW');
    const mk = (body: string) => new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig, create_only: '1' }), { method: 'PUT', body });

    expect((await PUT(mk('first') as never, putParams(OBJECT_PATH))).status).toBe(200);
    expect((await PUT(mk('second — a replay with the same URL') as never, putParams(OBJECT_PATH))).status).toBe(412);
    expect(await readFile(join(root, CONTAINER, OBJECT_PATH), 'utf8')).toBe('first');
  });

  it('PUT create_only: 일반 PUT 서명에 create_only=1을 붙이면 403(서명 공간이 다르다)', async () => {
    const { PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const plainSig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, 'PUT');
    const req = new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig: plainSig, create_only: '1' }), { method: 'PUT', body: 'x' });
    expect((await PUT(req as never, putParams(OBJECT_PATH))).status).toBe(403);
  });

  it('PUT create_only: create_only 서명에서 create_only=1을 떼어 «덮어쓰기 PUT»으로 바꾸면 403', async () => {
    const { PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const newSig = signLocalObject(SECRET, CONTAINER, OBJECT_PATH, exp, 'PUT_NEW');
    const req = new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(exp), sig: newSig }), { method: 'PUT', body: 'overwrite' });
    expect((await PUT(req as never, putParams(OBJECT_PATH))).status).toBe(403);
  });

  // ── 5156 — avatar는 DB에 영구 주소로 남는다 → 서명 없이 읽히는 «공개 컨테이너»(GCS public-read 버킷과 같은 뜻) ──
  async function putAvatar(container: string, objectPath: string, content: string) {
    const { PUT } = await import('./route');
    const exp = Date.now() + 60_000;
    const sig = signLocalObject(SECRET, container, objectPath, exp, 'PUT');
    const res = await PUT(new Request(url(`${container}/${objectPath}`, { exp: String(exp), sig }), { method: 'PUT', body: content }) as never,
      { params: Promise.resolve({ path: [container, ...objectPath.split('/')] }) });
    expect(res.status).toBe(200);
  }
  const getUnsigned = async (container: string, objectPath: string) => {
    const { GET } = await import('./route');
    return GET(new Request(`http://localhost/api/storage/local/${container}/${objectPath}`) as never,
      { params: Promise.resolve({ path: [container, ...objectPath.split('/')] }) });
  };

  it('GET: avatar 컨테이너의 avatar/ 이미지는 서명 없이 읽히고 이미지 형식 + nosniff로만 내려간다', async () => {
    await putAvatar('avatars', 'avatar/o1/m1/abc.png', 'png-bytes');
    const res = await getUnsigned('avatars', 'avatar/o1/m1/abc.png');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer()).toString('utf8')).toBe('png-bytes');
  });

  it('GET: 컨테이너 안의 심볼릭 링크가 밖을 가리켜도 밖 파일은 안 내준다(공개 · 서명 둘 다) → 404', async () => {
    // 컨테이너 밖(저장소 root 밖)에 비밀 파일을 두고, avatars/avatar/ 아래에서 그 파일로 링크를 건다.
    const outside = await mkdtemp(join(tmpdir(), 'sp-storage-outside-'));
    try {
      await writeFile(join(outside, 'secret.png'), 'TOP-SECRET');
      await mkdir(join(root, 'avatars', 'avatar', 'o1'), { recursive: true });
      await symlink(join(outside, 'secret.png'), join(root, 'avatars', 'avatar', 'o1', 'link.png'));
      const pub = await getUnsigned('avatars', 'avatar/o1/link.png');
      expect(pub.status).toBe(404);
      expect(await pub.text()).not.toContain('TOP-SECRET');
      // 서명 길도 같은 읽기 함수를 쓴다 — 서명이 맞아도 링크 너머 밖 파일은 안 내준다.
      await mkdir(join(root, CONTAINER, 'chat'), { recursive: true });
      await symlink(join(outside, 'secret.png'), join(root, CONTAINER, 'chat', 'link.txt'));
      const { GET } = await import('./route');
      const exp = Date.now() + 60_000;
      const sig = signLocalObject(SECRET, CONTAINER, 'chat/link.txt', exp);
      const signed = await GET(new Request(url(`${CONTAINER}/chat/link.txt`, { exp: String(exp), sig })) as never,
        { params: Promise.resolve({ path: [CONTAINER, 'chat', 'link.txt'] }) });
      expect(signed.status).toBe(404);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('GET: 컨테이너 폴더 자체가 root 밖으로 링크돼 있어도 밖 파일은 안 내준다 → 404', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'sp-storage-outside-c-'));
    try {
      await mkdir(join(outside, 'avatar', 'o1'), { recursive: true });
      await writeFile(join(outside, 'avatar', 'o1', 'x.png'), 'TOP-SECRET');
      await symlink(outside, join(root, 'avatars'));
      const res = await getUnsigned('avatars', 'avatar/o1/x.png');
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain('TOP-SECRET');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('GET: 링크 고리(a→b→a)도 500이 아니라 404', async () => {
    await mkdir(join(root, 'avatars', 'avatar', 'o1'), { recursive: true });
    await symlink(join(root, 'avatars', 'avatar', 'o1', 'b.png'), join(root, 'avatars', 'avatar', 'o1', 'a.png'));
    await symlink(join(root, 'avatars', 'avatar', 'o1', 'a.png'), join(root, 'avatars', 'avatar', 'o1', 'b.png'));
    expect((await getUnsigned('avatars', 'avatar/o1/a.png')).status).toBe(404); // ELOOP
  });

  it('GET: 디렉터리 · 경로 중간이 파일 같은 «없는 객체» 요청은 500이 아니라 404', async () => {
    await putAvatar('avatars', 'avatar/o1/m1/abc.png', 'png-bytes');
    expect((await getUnsigned('avatars', 'avatar/o1/m1/abc.png/deeper.png')).status).toBe(404); // ENOTDIR
    await mkdir(join(root, 'avatars', 'avatar', 'dir.png'), { recursive: true });
    expect((await getUnsigned('avatars', 'avatar/dir.png')).status).toBe(404); // 디렉터리(EISDIR)
  });

  it('GET: 저장 뿌리(root) 자체가 링크여도 정상 아바타는 200 — 컨테이너 쪽도 실제 경로로 풀어 비교한다', async () => {
    // 맥은 /var · /tmp 가 /private/... 로 가는 링크라 저장 뿌리가 그 아래면 글자 비교만으로는 정상 파일까지 404 가 된다.
    const real = await mkdtemp(join(tmpdir(), 'sp-storage-realroot-'));
    const linkRoot = join(tmpdir(), `sp-storage-linkroot-${Date.now()}`);
    try {
      await symlink(real, linkRoot);
      vi.resetModules();
      vi.stubEnv('STORAGE_LOCAL_ROOT', linkRoot);
      await putAvatar('avatars', 'avatar/o1/m1/abc.png', 'png-bytes');
      const res = await getUnsigned('avatars', 'avatar/o1/m1/abc.png');
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).toString('utf8')).toBe('png-bytes');
    } finally {
      await rm(linkRoot, { force: true });
      await rm(real, { recursive: true, force: true });
    }
  });

  it('GET: 서명 비밀값이 없는 운영형 서버에서도 공개 아바타 읽기는 500이 아니다(비밀값을 안 쓴다)', async () => {
    await putAvatar('avatars', 'avatar/o1/m1/abc.png', 'png-bytes');
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('STORAGE_LOCAL_SIGNING_SECRET', '');
    const res = await getUnsigned('avatars', 'avatar/o1/m1/abc.png');
    expect(res.status).toBe(200);
    // 서명이 필요한 길은 여전히 fail-closed(503).
    const { GET } = await import('./route');
    const closed = await GET(new Request(url(`${CONTAINER}/${OBJECT_PATH}`, { exp: String(Date.now() + 60_000), sig: 'x' })) as never,
      { params: Promise.resolve({ path: [CONTAINER, ...OBJECT_PATH.split('/')] }) });
    expect(closed.status).toBe(503);
  });

  it.each([
    ['다른 컨테이너(첨부)', CONTAINER, 'avatar/o1/m1/abc.png'],
    ['avatar/ 밖 경로', 'avatars', 'secret/o1/abc.png'],
    ['svg(스크립트를 담을 수 있는 형식)', 'avatars', 'avatar/o1/m1/abc.svg'],
    ['html', 'avatars', 'avatar/o1/m1/abc.html'],
    ['.. 경로 이탈', 'avatars', 'avatar/../../etc/passwd.png'],
  ])('GET: 공개가 아닌 것은 서명 없이 못 읽는다 — %s → 403', async (_label, container, objectPath) => {
    const res = await getUnsigned(container, objectPath);
    expect(res.status).toBe(403);
  });
});
