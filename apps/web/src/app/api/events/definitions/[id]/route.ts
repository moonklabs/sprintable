import { proxyToFastapi } from '@/lib/fastapi-proxy';

// story #2664 — org 커스텀 정의 수정/비활성. body는 부분 갱신(payload_schema/routing/
// block_template/action_auth/enabled 중 1개 이상) — 비활성화는 {enabled:false}로 표현한다
// (soft). key는 갱신 불가 필드라 body에 없음.
// story 5080 — DELETE: 조직 관리자가 «한 번도 쓰이지 않은» 자기 조직 정의를 지운다(BE가 판단: 나간 카드 · 적용 · 반복이 있으면 409 + 사람 말, 기본 정의 403, 다른 조직 404). 204 · 오류는 그대로 통과.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return proxyToFastapi(request, `/api/v2/events/definitions/${id}`);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return proxyToFastapi(request, `/api/v2/events/definitions/${id}`);
}
