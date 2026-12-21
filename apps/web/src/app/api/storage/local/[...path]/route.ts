import { type NextRequest, NextResponse } from 'next/server';
import { STORAGE_PROVIDER, resolveLocalSigningSecret } from '@/lib/storage/config';
import { verifyLocalObject } from '@/lib/storage/local-sign';
import { localPublicContentType } from '@/lib/storage/local-public';
import { localServedContentType } from '@/lib/storage/local-content-type';
import { LocalDiskStorageService } from '@/lib/storage/providers/local';
import { embeddedHostRefusal } from '@/lib/embedded-api-origin';

// E-STORAGE-SSOT S1 (D2): local provider 의 capability-URL serve.
//
// 이 라우트는 **신규 authz 결정을 하지 않는다**. sign 라우트(`/api/attachments/sign`)가 기존 BE
// authorize 게이트를 통과한 뒤 발급한 단기 HMAC 토큰만 검증한다(GCS V4 signed URL 과 동치).
// 단 하나의 예외 = 공개 컨테이너(5156): avatar 이미지(`local-public.ts`)는 GCS public-read 버킷과 같은 뜻으로
// 서명 없이 읽힌다(DB 에 영구로 남는 주소라 서명이 못 든다). 그 밖은 전부 서명이 필요하다.
// local provider 일 때만 활성(GCS/S3 배포에서는 404 → 표면 노출 0). range/CDN 미지원(최소 serve).
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  // story 5172 — this route is left out of the proxy matcher (the proxy buffers bodies at 10 MB), and the proxy is where an embedded server refuses a foreign `Host`
  // (story 4825, DNS rebinding). The same refusal runs here, first, so leaving the proxy does not leave that door open. `null` outside an embedded server.
  const hostRefusal = embeddedHostRefusal(request);
  if (hostRefusal) return hostRefusal;
  if (STORAGE_PROVIDER !== 'local') {
    return NextResponse.json({ error: { message: 'not found' } }, { status: 404 });
  }

  const { path } = await params;
  if (!path || path.length < 2) {
    return NextResponse.json({ error: { message: 'invalid path' } }, { status: 400 });
  }
  const container = path[0]!;
  const objectPath = path.slice(1).join('/');

  // 공개 컨테이너(avatar 이미지)는 서명 없이 — GCS public-read 버킷과 같은 뜻(local-public.ts).
  const publicType = localPublicContentType(container, objectPath);
  if (publicType) {
    // 공개 읽기는 서명을 안 쓰므로 비밀값 없이 만든다(기본 인자는 prod 에서 비밀값이 없으면 throw → 500).
    const pub = await new LocalDiskStorageService(undefined, '').readObject(container, objectPath);
    if (pub === null) return NextResponse.json({ error: { message: 'not found' } }, { status: 404 });
    return new NextResponse(new Uint8Array(pub), {
      status: 200,
      headers: { 'content-type': publicType, 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' },
    });
  }

  const { searchParams } = new URL(request.url);
  const exp = Number(searchParams.get('exp'));
  const sig = searchParams.get('sig') ?? '';

  // fail-closed: prod 에서 secret 미설정이면 resolveLocalSigningSecret() 가 throw → 503(서명 검증 불가).
  let secret: string;
  try {
    secret = resolveLocalSigningSecret();
  } catch {
    return NextResponse.json(
      { error: { message: 'local storage signing not configured' } },
      { status: 503 },
    );
  }

  if (!verifyLocalObject(secret, container, objectPath, exp, sig)) {
    return NextResponse.json({ error: { message: 'invalid or expired signature' } }, { status: 403 });
  }

  const body = await new LocalDiskStorageService().readObject(container, objectPath);
  if (body === null) {
    return NextResponse.json({ error: { message: 'not found' } }, { status: 404 });
  }

  // S3: disposition(inline|attachment) — GCS responseDisposition / S3 ResponseContentDisposition 와 동치.
  const disposition = searchParams.get('disposition') === 'attachment' ? 'attachment' : 'inline';
  const headers: Record<string, string> = {
    // story 5170: the file's own type when it is on the safe list (local-content-type.ts), else octet-stream as before.
    'content-type': localServedContentType(objectPath),
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-store',
    'content-disposition': disposition,
  };
  return new NextResponse(new Uint8Array(body), { status: 200, headers });
}

// story dc3d62f4(BE·스토리지·self-host, 부수 MEDIUM 처방) — BE `local.py::signed_write_url`가
// PUT 서명 URL을 이미 발급하고 있었는데(`method=PUT` 쿼리·payload에 `PUT:` 접두어) 이 라우트엔
// PUT 수신 핸들러 자체가 없어 self-host local 배포에서 업로드가 100% 실패했다. GET과 동일한
// authz 원칙(신규 결정 0, 단기 HMAC 토큰만 검증) — method='PUT'로 검증해 GET 서명 재사용을
// 차단한다(별개 시그니처 공간이라야 read capability로 write를 못 함).
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  // story 5172 — this route is left out of the proxy matcher (the proxy buffers bodies at 10 MB), and the proxy is where an embedded server refuses a foreign `Host`
  // (story 4825, DNS rebinding). The same refusal runs here, first, so leaving the proxy does not leave that door open. `null` outside an embedded server.
  const hostRefusal = embeddedHostRefusal(request);
  if (hostRefusal) return hostRefusal;
  if (STORAGE_PROVIDER !== 'local') {
    return NextResponse.json({ error: { message: 'not found' } }, { status: 404 });
  }

  const { path } = await params;
  if (!path || path.length < 2) {
    return NextResponse.json({ error: { message: 'invalid path' } }, { status: 400 });
  }
  const container = path[0]!;
  const objectPath = path.slice(1).join('/');

  const { searchParams } = new URL(request.url);
  const exp = Number(searchParams.get('exp'));
  const sig = searchParams.get('sig') ?? '';

  let secret: string;
  try {
    secret = resolveLocalSigningSecret();
  } catch {
    return NextResponse.json(
      { error: { message: 'local storage signing not configured' } },
      { status: 503 },
    );
  }

  // create_only=1 이면 «이미 있으면 거절» 서명(PUT-NEW)으로만 검증한다 — 쿼리를 떼거나 붙여 바꾸면
  // 서명이 안 맞아 403. 일반 PUT과 서명 공간이 따로다(local-sign.ts).
  const createOnly = searchParams.get('create_only') === '1';
  if (!verifyLocalObject(secret, container, objectPath, exp, sig, createOnly ? 'PUT_NEW' : 'PUT')) {
    return NextResponse.json({ error: { message: 'invalid or expired signature' } }, { status: 403 });
  }

  const body = Buffer.from(await request.arrayBuffer());
  const storage = new LocalDiskStorageService();
  if (createOnly) {
    // GCS x-goog-if-generation-match 실패와 같은 412 — 확인과 쓰기가 한 동작이라 동시 PUT도 하나만 쓴다.
    const created = await storage.putObjectIfAbsent(container, objectPath, body);
    if (!created) {
      return NextResponse.json({ error: { message: 'object already exists' } }, { status: 412 });
    }
    return new NextResponse(null, { status: 200 });
  }
  const contentType = request.headers.get('content-type') ?? undefined;
  await storage.putObject(container, objectPath, body, contentType);

  return new NextResponse(null, { status: 200 });
}
