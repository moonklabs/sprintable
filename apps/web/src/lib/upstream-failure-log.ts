/**
 * story #5223 — `UPSTREAM_UNREACHABLE`(503)을 낼 때 «왜 못 닿았는지»를 서버 로그 한 줄로 남긴다. 봉투만으로는 연결이 끊긴 것(ECONNRESET ·
 * UND_ERR_SOCKET)과 백엔드가 꺼진 것(ECONNREFUSED)을 가를 수 없었다.
 *
 * 남기는 것은 오류 코드 · 메서드 · 리소스 종류뿐이다. 오류 문장은 주소나 값을 담을 수 있어 싣지 않는다.
 */
import { routeKindForPath } from './server-timing';

const CODE = /^[A-Z][A-Z0-9_]{2,39}$/;

/** fetch가 던진 오류의 코드. Node fetch는 `TypeError('fetch failed')`로 감싸고 진짜 까닭은 `cause`에 둔다. 코드 모양이 아니면 `UNKNOWN`. */
export function upstreamFailureCode(err: unknown): string {
  let e: unknown = err;
  for (let depth = 0; depth < 4 && e !== null && typeof e === 'object'; depth += 1) {
    const { code, cause } = e as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && CODE.test(code)) return code;
    e = cause;
  }
  return 'UNKNOWN';
}

/** `phase`: `request` = 응답 머리를 받기 전 · `body` = 머리는 받았고 본문을 읽다가. */
export function logUpstreamUnreachable(err: unknown, at: { method: string; path: string; phase: 'request' | 'body' }): void {
  console.error(JSON.stringify({
    message: 'bff_upstream_unreachable', code: upstreamFailureCode(err), phase: at.phase, method: at.method, kind: routeKindForPath(at.path),
  }));
}
