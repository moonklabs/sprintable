// @vitest-environment jsdom
//
// story #3402(Phase1·마케팅운영, AC5/AC6) — 채널 포스트 편집·상신. content/[draftId]/
// page.test.tsx와 동형 harness — 이 파일은 편집+상신까지만 pin한다(승인 카드는 ④,
// 발행/부분성공은 PR2 몫).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { LONG_ROUTES } from '@/lib/bff-route-timeouts';
import koMessages from '../../../../../../messages/ko.json';
import { formatScheduledAt, resolveDisplayTimezone } from '@/lib/schedule-format';

const { useDashboardContextMock } = vi.hoisted(() => ({ useDashboardContextMock: vi.fn() }));
const { useParamsMock } = vi.hoisted(() => ({ useParamsMock: vi.fn() }));

vi.mock('@/app/dashboard/dashboard-shell', () => ({
  useDashboardContext: () => useDashboardContextMock(),
  // story #4017 — OFF 상태 테스트라 레거시 값 그대로(실 훅의 navV3Flags undefined 분기와 동형).
  useChatsHref: () => '/chats',
  useConnectRulesHref: (fallback: string) => fallback,
}));
// story #4336 PR2 — 영상 확정 작업 기다리기: 이 파일은 고정 횟수 flush(마이크로태스크)로 진행을 맞춘다 → 타이머(매크로태스크) 없이 작업 상태를
// 곧바로 한 번 묻는 대역(같은 주소 · 같은 목 응답). 폴링 간격 · 멈춤 규칙은 lib/background-job.test.ts가 따로 본다.
vi.mock('@/lib/background-job', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/background-job')>();
  return {
    ...actual,
    waitForBackgroundJob: async (orgId: string, jobId: string) => {
      const res = await fetch(`/api/organizations/${orgId}/background-jobs/${jobId}`);
      const json = (await res.json()) as { data?: unknown };
      return json.data ?? null;
    },
  };
});
vi.mock('next/navigation', () => ({
  useParams: () => useParamsMock(),
}));

import ChannelPostEditPage from './page';
import type { CommandStatus, FailureKind } from '@/components/content/failure-action';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="ko" messages={koMessages} timeZone="Asia/Seoul">
      {node}
    </NextIntlClientProvider>
  );
}

const ORG_ID = 'org-1';
const DRAFT_ID = 'd1';

beforeEach(() => {
  // story #3402 PR2 ②-a — content/[draftId]/page.test.tsx(site-posts)와 동일 관례:
  // 발행 취소 버튼 role 게이팅 기본값은 'owner'(기존 테스트 전부가 "권한 있음" 전제).
  // member 케이스는 개별 테스트가 이 값을 덮어쓴다.
  useDashboardContextMock.mockReturnValue({ orgId: ORG_ID, orgMemberships: [], projectMemberships: [], role: 'owner' });
  useParamsMock.mockReturnValue({ draftId: DRAFT_ID });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

const DRAFT_DETAIL = {
  draft_id: DRAFT_ID, work_item_id: 'w1', channel: 'threads', connection_id: 'c1',
  // story #3614(AC2) — draft|withdrawn. 기본값 'draft'(대부분 테스트가 이 스토리와 무관).
  draft_status: 'draft' as string,
  // story #3614 CHANGES(유나 재판정) — 서버 계산값. 기본 true(대부분 테스트가 폐기와
  // 무관하므로 버튼이 항상 뜨는 쪽이 자연스러운 기본, can_unpublish 기본값 관례와 동형).
  can_withdraw: true as boolean,
  current_version: 1,
  gate_status: null as string | null, reapproval_required: null as boolean | null,
  sealed_content_sha256: null as string | null, body_sha256: 'h1',
  publication_status: null as 'container_created' | 'published' | 'failed' | null,
  permalink: null as string | null, external_id: null as string | null, error_code: null as string | null,
  published_at: null as string | null,
  published_body_sha256: null as string | null,
  command_status: null as string | null,
  // story #3426 — gate.sealed_scheduled_at(승인된 예약 시각). story #3808 정정
  // 決定으로 blockedByCommandInFlight의 「예약 vs backoff」 판별축이 됨(기본값
  // null=대부분 테스트가 예약과 무관, backoff-pending 취급).
  scheduled_at: null as string | null,
  // B3(페드루 PO, 2026-09-04 13:14Z) — 실패 배지 mount에 쓰는 나머지 필드.
  command_reason_code: null as string | null,
  // story #3815(페드루 PO CHANGES 2, 2026-09-12) — command_reason_code===
  // 'YOUTUBE_QUOTA_EXCEEDED'일 때만 채워진다(그 외는 계속 null).
  command_reason_reset_at: null as string | null,
  failure_kind: null as string | null,
  next_retry_at: null as string | null,
  processing_kind: null as string | null,
  // story f061c1a3 — 재시도 BFF가 붙일 대상 command.
  command_id: null as string | null,
  // story #3499(PO 確定 2026-09-05) — 최신 ChannelPublication.id. BE #3844 조각4
  // (미착지) 의존, 기본값 null(대부분 테스트가 이 스토리와 무관).
  publication_id: null as string | null,
  // story #3815 PR4(페드루 PO 決定 2026-09-12 14:59Z) — BE 갭(디디 소 PR 착지 전
  // 항상 undefined 취급, 기본값 null로 대부분 테스트가 회귀 0).
  publication_privacy_locked: null as boolean | null,
  // story 15e481ce(#3453 AC2) — 이 채널 변형이 파생된 원문.
  source_content_item_id: null as string | null,
  // story #3457 후속(BE #3817 착지분) — 원문 제목 + staleness 판정용 버전 id 2종.
  source_title: null as string | null,
  source_site_post_version_id: null as string | null,
  source_current_site_post_version_id: null as string | null,
  // story #3453 AC3 후속(BE 판정 이관) — null=모른다(기본값).
  source_changed: null as boolean | null,
  // story #3514(lint-on-read, PO 確定 2026-09-05) — 단건 GET의 규칙 위반 목록.
  // 기본값 빈 배열(대부분 테스트가 이 스토리와 무관 — "위반 없음"이 기본).
  violations: [] as { code: string; field: string; value: string; hint_key: string; settings_path: string }[],
};
const VERSION_1 = {
  version_id: 'v1', version: 1, draft_id: DRAFT_ID, text: '초안 본문입니다', link_url: null,
  body_sha256: 'h1', author_kind: 'agent', created_at: '2026-09-03T03:50:00+00:00', tagged_link_preview: null,
  hook_key: null as string | null,
};

function stubFetch(opts: {
  versions?: unknown[];
  maxTextLength?: number | null;
  accountLabel?: string | null;
  limitOk?: { quota_usage: number; quota_total: number } | false;
  // story #3500(BE #3498, 미착지) — 잔량 조회 응답(기본=정책 미설정)·false=502.
  genBudgetOk?: { limit_minor: number | null; spent_minor: number; remaining_minor: number | null; currency: 'KRW' | 'USD' | null; period: 'month' } | false;
  // story #3808(Phase3·3-3 PR5a) — genBudgetOk와 동형(별도 지갑, x/x_sandbox
  // 채널 draft에서만 실제로 호출됨).
  apiUsageBudgetOk?: { limit_minor: number | null; spent_minor: number; remaining_minor: number | null; currency: 'KRW' | 'USD' | null; period: 'month' } | false;
  draftDetail?: Partial<typeof DRAFT_DETAIL> & { command_retryable?: boolean; command_failure_detail?: Record<string, unknown> | null };
  onSave?: (body: unknown) => { status: number; body: unknown };
  onSubmit?: (body: unknown) => { status: number; body: unknown };
  onPublish?: () => { status: number; body: unknown };
  onCancelScheduled?: () => { status: number; body: unknown };
  onUnpublish?: () => { status: number; body: unknown };
  // story #3614 — 폐기(withdraw) 응답 override. 기본=성공(draft.status=withdrawn).
  onWithdraw?: () => { status: number; body: unknown };
  // story #3402·PR#3764/#3767(페드루 PO 정정 2026-09-04 02:00Z) — GATE_ALREADY_HELD의
  // best-effort 상대 초안 조회. undefined=엔드포인트 자체가 404(구 계약, #3767 착지 전
  // 상황 재현) · { text_preview: null }=필드는 있는데 값이 없음 · 값 있으면 그 미리보기.
  holdingDraft?: { text_preview: string | null } | undefined;
  // story #3402(카디르 QA 2026-09-04) — AC2 "키 부재" 재현용. `draftDetail`은 DRAFT_DETAIL
  // 위에 스프레드 병합되므로 override 쪽에서 키를 빼도 base의 값이 살아남는다(고전
  // 함정) — 병합 "후"에 명시적으로 delete해야 진짜 키 부재를 재현한다.
  omitGateStatusKey?: boolean;
  // story #3426 — 연결의 회수 판정값. 기본값은 "회수 가능"(대부분 테스트가 게이팅 자체를
  // 안 다루므로 기본은 열려 있는 쪽이 자연스럽다) — 개별 테스트가 덮어써 막힌 경우를 본다.
  canUnpublish?: boolean;
  unpublishBlockedReason?: 'unsupported' | 'scope_insufficient' | null;
  // story #3458 — 연결 «상태»(토큰 등). 기본 'active'.
  connectionStatus?: 'active' | 'expired' | 'revoked' | 'error';
  connectionsOk?: boolean;
  // story #3671(유나 QA 2026-09-07) — 기본 'c1'은 2자라 channelConnectionIdentityLabel의
  // 「…뒤 8자」 절단 자체가 재현이 안 된다(2자는 잘라도 그대로 2자) — 절단이 실제로
  // 일어나는 걸 단언하려면 36자 uuid 표본이 필요한 테스트가 이 값을 덮어쓴다. draftDetail
  // 의 connection_id도 같이 맞춰야 conn을 찾는다(호출부 책임 — 이 헬퍼가 자동 동기화하지
  // 않음, DRAFT_DETAIL 기본 connection_id='c1'과 이 값이 다르면 draftDetail도 함께 override).
  connectionId?: string;
  // story #3428 — 이미지 규격(어댑터 성질). 기본값 0 = 이미지 미지원(기존 74건 전부가
  // 이 값을 몰라도 되므로 명시 안 하면 첨부 칸 자체가 안 뜨는 쪽이 자연스러운 기본).
  imageMaxCount?: number;
  // story #3530 — 하한 선언(0=미선언, 기존 74건 기본값 그대로 회귀 0)·상한(기존 74건
  // 기본값 10 유지, IG 실값(1.91) 테스트만 덮어씀).
  imageAspectMin?: number;
  imageAspectMax?: number;
  // story #3538(BE #3886) — 기본 false(기존 테스트 전부 회귀 0).
  imageRequired?: boolean;
  onImageUploadUrl?: (body: unknown) => { status: number; body: unknown };
  onImagePut?: () => { status: number };
  onImageConfirm?: (body: unknown) => { status: number; body: unknown };
  // B2 테스트 전용 — PUT 응답을 이 promise가 풀릴 때까지 붙들어 'uploading' phase에
  // 머무는 순간을 관찰 가능하게 한다.
  imagePutGate?: Promise<void>;
  // B1(페드루 PO, 2026-09-04 13:26Z) — confirm 성공 뒤 단건 GET을 다시 부르는지, 그
  // 재조회가 서버 값(예: 재오픈된 gate_status)을 통째로 반영하는지 재현하는 스위치.
  // 지정하면 confirm 성공 이후의 단건 GET 응답이 이 값으로 바뀐다(그 前까지는 기본
  // draftDetail 그대로).
  draftAfterImageConfirm?: Record<string, unknown>;
  // story f061c1a3 — 재시도 BFF 응답+성공 뒤 단건 GET 재조회가 반영할 서버 값(보통
  // command_status='pending').
  onRetry?: (commandId: string) => { status: number; body?: unknown };
  draftAfterRetry?: Record<string, unknown>;
  // story #4290 — 재시도가 거절(404)됐을 때 서버의 지금 상태(그 사이 다른 시도가 명령을 움직였다). 없으면 거절 전 그대로.
  draftAfterRejectedRetry?: Record<string, unknown>;
  // story #4290 — 답변 재시도 뒤 다시 읽는 댓글 목록(없으면 처음 목록 그대로).
  commentsAfterReplyRetry?: Parameters<typeof stubFetch>[0]['commentsResponse'];
  // story #3499 — /publications/{id}/insights 응답. 넘기지 않으면(대부분 테스트가
  // publication_id 자체가 null이라 이 fetch를 아예 안 탄다) 빈 배열.
  insightSnapshots?: unknown[];
  // story #3517(Phase2·FE, BE #3865 조각①) — 댓글 목록 응답(옵션 생략=uncollected).
  commentsResponse?: {
    last_collected_at: string | null;
    comments: {
      id: string; external_comment_id: string; author_display_name: string | null; text: string;
      external_created_at: string | null; captured_at: string; deleted_at: string | null;
      // story #3544 조각⑧ — 답변 실패 얼굴 테스트용(옵션, 대부분 시나리오는 생략).
      reply?: {
        id: string; status: string; external_reply_url: string | null; command_id: string | null;
        command_status: string | null; failure_kind: string | null;
        next_attempt_at: string | null; reason_code: string | null; command_retryable?: boolean;
      } | null;
      // story #3596(BE additive) — 「이어서 답변」 3갈래 판정에 쓴다(옵션, 대부분
      // 시나리오는 생략 — 없으면 open_reply_draft=null·sent_replies_count=0 폴백).
      open_reply_draft?: { id: string; status: string; text: string } | null;
      sent_replies_count?: number;
    }[];
    active_count: number;
    deleted_count: number;
  };
  commentsStatus?: number;
  onCommentsRefresh?: () => { status: number; body: unknown; headers?: Record<string, string> };
  // story #3519(§16-7 2부) — 이미지 confirm 성공 「직후」의 단건 GET 재조회(부수)만
  // 네트워크단 reject시킨다(격리 회귀가드).
  rejectDraftRefetchAfterImageConfirm?: boolean;
  // story #3517(BE #3867 조각②) — 댓글 「스토리로 전환」·「답변」 BFF 응답.
  onCommentFollowUp?: (body: unknown) => { status: number; body: unknown };
  onCommentReplyDraft?: (body: unknown) => { status: number; body: unknown };
  onCommentReplySubmit?: () => { status: number; body: unknown };
  // story #3544 조각⑧ — voided(봉인 불일치) 「다시 상신」의 prefill용 단건 GET.
  onCommentReplyGet?: () => { status: number; body: unknown };
  // story #3544(3517 조각③) — dead_letter 답변 「다시 보내기」(공용 publication-commands
  // /{id}/retry, org 스코프 — channel-posts/publication-commands 쪽과 다른 URL).
  onCommentReplyRetry?: () => { status: number; body: unknown };
  // story #3550(Phase2·풀스택, BE 2/2 #3910 계약) — 캐러셀 N장 목록. 기본값 빈
  // 배열(첨부 0장, 기존 시나리오 전부 회귀 0). image_id/position이 삭제·재정렬
  // 대상 키다.
  initialImages?: {
    image_id: string; draft_id: string; version_id: string; version: number;
    original_width: number; original_height: number; original_bytes: number;
    final_width: number; final_height: number; final_bytes: number;
    was_converted: boolean; image_url: string | null; position: number;
  }[];
  onImageDelete?: (imageId: string) => { status: number; body: unknown };
  onImageReorder?: (imageIds: string[]) => { status: number; body: unknown };
  // story #3556(§17-23, PO 確定 2026-09-06) — 릴스 영상 규격(image_*와 동형 관례).
  // 기본값 0/[] = 영상 미지원(기존 시나리오 전부 회귀 0 — 슬롯 자체가 안 뜬다).
  videoMaxBytes?: number;
  videoMaxSeconds?: number;
  videoMinSeconds?: number;
  videoAspectTarget?: number;
  videoAspectTolerance?: number;
  videoCodecs?: string[];
  onVideoUploadUrl?: (body: unknown) => { status: number; body: unknown };
  onVideoConfirm?: (body: unknown) => { status: number; body: unknown };
  /** story #4336 PR2 — 영상 확정 작업 상태 보기를 이 약속이 풀릴 때까지 붙잡는다(느린 작업 흉내). */
  videoJobGate?: Promise<void>;
  // story #3808(Phase3·3-3 PR5b-2, 페드루 PO 確定 2026-09-12) — 스레드 이어쓰기
  // 상한(image_max_count와 동형 관례). 기본값 0=미지원(기존 시나리오 전부 회귀
  // 0 — 목록 UI 자체가 안 뜬다).
  threadMaxSegments?: number;
  // 발행 POST 성공(또는 실패) 「직후」 재조회(refreshDraftAndVersionsAfterImagesMutation
  // 재사용, threadMaxSegments>0일 때만 발동)가 반영할 서버 값 — draftAfterRetry와
  // 동형 관례. thread_segments 배열의 실측 갱신을 재현하는 용도.
  draftAfterPublish?: Record<string, unknown>;
  // story #4336 — 발행이 «발행 중»으로 답한 뒤 초안 다시 읽기마다 차례로 덮을 서버 값(워커가 끝낸 상태 재현).
  detailAfterPublishSequence?: Record<string, unknown>[];
  // story #4336 — 발행 취소(워커 예산 밖) 응답 · 성공 뒤 서버 값.
  onCancelPublish?: () => { status: number; body: unknown };
  draftAfterCancelPublish?: Record<string, unknown>;
  // story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — YouTube 능력 플래그 3종
  // (thread_max_segments와 동형 관례, 기본값은 기존 시나리오 전부 회귀 0이 되도록
  // false/미지원).
  videoRequired?: boolean;
  youtubeMetadataRequired?: boolean;
  privacyLocked?: boolean;
}) {
  const versions = opts.versions ?? [VERSION_1];
  const draftDetail: Record<string, unknown> = { ...DRAFT_DETAIL, ...opts.draftDetail };
  if (opts.omitGateStatusKey) delete draftDetail.gate_status;
  let currentDraftDetail = draftDetail;
  let published = false;
  const detailSequence = [...(opts.detailAfterPublishSequence ?? [])];
  let rejectNextDraftRefetch = false;
  let commentReplyRetried = false;
  let currentImages = opts.initialImages ?? [];
  const confirmedVideoJobs = new Map<string, unknown>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}`) {
        // story #3519(§16-7 2부) — 이미지 업로드 confirm 성공 뒤 재조회(부수) 격리
        // 회귀가드용. rejectDraftRefetchAfterImageConfirm이 켜지면 confirm이 성공한
        // 「다음」 이 URL 호출(=재조회)만 네트워크단 reject한다(최초 페이지 로드
        // 호출은 그대로 성공).
        if (rejectNextDraftRefetch) { rejectNextDraftRefetch = false; throw new Error('network down'); }
        if (published && detailSequence.length) currentDraftDetail = { ...currentDraftDetail, ...detailSequence.shift() };
        // story #4290 — 서버처럼 command_retryable을 싣는다(사람이 볼 때 `viewer_can_retry`: dead_letter · blocked(일시정지 제외) → 참).
        // 테스트가 값을 직접 주면 그 값.
        const served = 'command_retryable' in currentDraftDetail ? currentDraftDetail
          : {
            ...currentDraftDetail,
            command_retryable: currentDraftDetail.command_status === 'dead_letter'
              || (currentDraftDetail.command_status === 'blocked' && currentDraftDetail.failure_kind !== 'paused'),
          };
        return { ok: true, status: 200, json: async () => ({ data: served, error: null, meta: null }) };
      }
      // story #3402·PR#3767 — GATE_ALREADY_HELD best-effort 상대 초안 단건 조회. 테스트의
      // holding_draft_id는 항상 'd9'(현재 편집 중인 DRAFT_ID와 다른 값)로 고정한다.
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/d9`) {
        if (opts.holdingDraft === undefined) return { ok: false, status: 404, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ data: opts.holdingDraft, error: null, meta: null }) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/versions`) {
        return { ok: true, status: 200, json: async () => ({ data: versions, error: null, meta: null }) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-connections`) {
        // 페드루 PO nit(2026-09-04 09:07Z) — 연결 조회 자체가 실패하면 unpublishGate가
        // undefined로 남는다("모른다") — 그 경로를 재현하는 스위치.
        if (opts.connectionsOk === false) return { ok: false, status: 500, json: async () => ({}) };
        // ⚠️`??`는 null도 nullish라 여기서 쓰면 "명시적으로 null을 넘긴" 테스트 케이스가
        // 조용히 500으로 되돌아간다 — 호출부가 필드 자체를 안 넘겼을 때만 500 기본값.
        const maxTextLength = 'maxTextLength' in opts ? opts.maxTextLength : 500;
        const accountLabel = 'accountLabel' in opts ? opts.accountLabel : 'Marketing Bot';
        const canUnpublish = opts.canUnpublish ?? true;
        const unpublishBlockedReason = opts.unpublishBlockedReason ?? null;
        // story #3458 — 연결 «상태»(토큰 등). 기본값 active(기존 테스트 전부가 "정상
        // 연결" 전제) — expired/revoked/error는 개별 테스트가 덮어쓴다.
        const connectionStatus = opts.connectionStatus ?? 'active';
        return {
          ok: true, status: 200,
          json: async () => ({
            data: [{
              id: opts.connectionId ?? 'c1', channel: 'threads', max_text_length: maxTextLength, account_label: accountLabel, account_id: 'acct-1',
              can_unpublish: canUnpublish, unpublish_blocked_reason: unpublishBlockedReason, status: connectionStatus,
              image_formats: ['image/jpeg', 'image/png'], image_max_bytes: 8 * 1024 * 1024,
              image_aspect_max: opts.imageAspectMax ?? 10, image_aspect_min: opts.imageAspectMin ?? 0,
              image_width_min: 320, image_width_max: 1440,
              image_color_space: 'sRGB', image_max_count: opts.imageMaxCount ?? 0,
              // story #3538(BE #3886) — 기본 false(기존 테스트 전부 회귀 0).
              image_required: opts.imageRequired ?? false,
              // story #3556 — 영상 규격(기본 0/[]=미지원, 기존 시나리오 전부 회귀 0).
              video_max_bytes: opts.videoMaxBytes ?? 0,
              video_max_seconds: opts.videoMaxSeconds ?? 0,
              video_min_seconds: opts.videoMinSeconds ?? 0,
              video_aspect_target: opts.videoAspectTarget ?? 0,
              video_aspect_tolerance: opts.videoAspectTolerance ?? 0,
              video_codecs: opts.videoCodecs ?? [],
              thread_max_segments: opts.threadMaxSegments ?? 0,
              video_required: opts.videoRequired ?? false,
              youtube_metadata_required: opts.youtubeMetadataRequired ?? false,
              privacy_locked: opts.privacyLocked ?? false,
            }],
            error: null, meta: null,
          }),
        };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-connections/c1/publishing-limit`) {
        if (opts.limitOk === false) return { ok: false, status: 502, json: async () => ({}) };
        const limit = opts.limitOk ?? { quota_usage: 3, quota_total: 250 };
        return { ok: true, status: 200, json: async () => ({ data: limit, error: null, meta: null }) };
      }
      // story #3500(BE #3498, 미착지) — 잔량 조회. 기본값은 정책 미설정(null)이라
      // 대부분의 기존 테스트는 GenerationBudgetIndicator가 아무것도 안 그린다.
      if (url === `/api/organizations/${ORG_ID}/generation-budget`) {
        if (opts.genBudgetOk === false) return { ok: false, status: 502, json: async () => ({}) };
        const budget = opts.genBudgetOk
          ?? { limit_minor: null, spent_minor: 0, remaining_minor: null, currency: null, period: 'month' };
        return { ok: true, status: 200, json: async () => ({ data: budget, error: null, meta: null }) };
      }
      // story #3808(Phase3·3-3 PR5a) — X 종량 API 지출 잔량 조회(x/x_sandbox
      // draft에서만 실제로 호출됨, generation-budget과 동형 기본값).
      if (url === `/api/organizations/${ORG_ID}/api-usage-budget`) {
        if (opts.apiUsageBudgetOk === false) return { ok: false, status: 502, json: async () => ({}) };
        const budget = opts.apiUsageBudgetOk
          ?? { limit_minor: null, spent_minor: 0, remaining_minor: null, currency: null, period: 'month' };
        return { ok: true, status: 200, json: async () => ({ data: budget, error: null, meta: null }) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/assets/upload-url` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        const result = opts.onImageUploadUrl?.(body) ?? {
          status: 200,
          body: { upload_url: 'https://storage.example/put', object_path: 'channel-media/o/d1/x.jpg', expires_at: '2026-09-04T12:10:00Z', max_bytes: 26214400, required_put_headers: {} },
        };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === 'https://storage.example/put' && init?.method === 'PUT') {
        if (opts.imagePutGate) await opts.imagePutGate;
        const result = opts.onImagePut?.() ?? { status: 200 };
        return { ok: result.status < 400, status: result.status, json: async () => ({}) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/assets/confirm` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        const result = opts.onImageConfirm?.(body) ?? {
          status: 201,
          body: {
            image_id: `img${currentImages.length + 1}`, draft_id: DRAFT_ID, version_id: 'v2', version: 2,
            original_width: 4000, original_height: 3000, original_bytes: 12000000,
            final_width: 1440, final_height: 1080, final_bytes: 3100000,
            was_converted: true, image_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/x.jpg',
            position: currentImages.length,
          },
        };
        const ok = result.status < 400;
        if (ok) {
          if (opts.rejectDraftRefetchAfterImageConfirm) rejectNextDraftRefetch = true;
          // B1 — 실제 백엔드라면 confirm이 반영한 이미지 필드가 그다음 단건 GET에도
          // 그대로 실린다(같은 draft 행). 목(mock)도 그 사실을 반영해야 재조회 검증이
          // 뜻이 있다 — 그 위에 draftAfterImageConfirm(게이트 재오픈 등 이 조각이 별도로
          // 바꾸는 필드)을 덮어쓴다.
          const confirmed = result.body as {
            version?: number; image_url?: string | null; original_width?: number; original_bytes?: number;
            final_width?: number; final_bytes?: number; was_converted?: boolean;
          };
          currentDraftDetail = {
            ...currentDraftDetail,
            current_version: confirmed.version,
            thumbnail_url: confirmed.image_url,
            image_original_width: confirmed.original_width,
            image_original_bytes: confirmed.original_bytes,
            image_final_width: confirmed.final_width,
            image_final_bytes: confirmed.final_bytes,
            image_was_converted: confirmed.was_converted,
            ...opts.draftAfterImageConfirm,
          };
          // story #3550 — confirm 성공은 캐러셀 목록에도 새 이미지 1장을 더한다
          // (BE의 carry-forward: 기존 이미지도 이 새 버전으로 옮겨 붙지만, 이
          // 목(mock)엔 버전 축 자체가 없어 「현재 목록 + 새 이미지」로 근사한다 —
          // 페이지가 confirm 뒤 이 목록 엔드포인트를 다시 불러 반영하는지가
          // 검증 대상이지, 이 mock의 버전 정합 자체는 아니다).
          currentImages = [...currentImages, result.body as typeof currentImages[number]];
        }
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      // story #3556(§17-23) — 영상 업로드-url(BFF 형제, PR#3916 완전 동형). PUT
      // 자체는 XHR로 나가(진행률 이벤트) fetch 목을 안 거친다 — stubXhrForVideoUpload
      // 별도 헬퍼가 담당.
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/assets/video/upload-url` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        const result = opts.onVideoUploadUrl?.(body) ?? {
          status: 200,
          body: { upload_url: 'https://storage.example/video-put', object_path: 'channel-media/o/d1/x.mp4', expires_at: '2026-09-06T12:10:00Z', max_bytes: 104857600, required_put_headers: {} },
        };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/assets/video/confirm` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        const result = opts.onVideoConfirm?.(body) ?? {
          status: 201,
          body: {
            video_id: 'vid1', draft_id: DRAFT_ID, version_id: 'v2', version: 2,
            duration_seconds: 12.5, width: 1080, height: 1920, codec: 'avc1',
            original_bytes: 20000000, video_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/x.mp4',
          },
        };
        const ok = result.status < 400;
        if (ok) {
          const confirmed = result.body as { version?: number; video_url?: string | null };
          currentDraftDetail = { ...currentDraftDetail, current_version: confirmed.version, video_url: confirmed.video_url };
          // story #4336 PR2 — 영상 확정은 작업화: 202 + 작업. 끝난 작업(아래 GET)이 이 영상을 결과로 돌려준다.
          confirmedVideoJobs.set('job-video-1', result.body);
          return { ok: true, status: 202, json: async () => ({ data: { id: 'job-video-1', kind: 'channel_video_confirm', status: 'pending', result: null, error: null }, error: null, meta: null }) };
        }
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      const jobMatch = url.match(new RegExp(`^/api/organizations/${ORG_ID}/background-jobs/([^/]+)$`));
      if (jobMatch && (!init || init.method === undefined || init.method === 'GET')) {
        if (opts.videoJobGate) await opts.videoJobGate;
        const video = confirmedVideoJobs.get(jobMatch[1] as string);
        return {
          ok: true, status: 200,
          json: async () => ({ data: { id: jobMatch[1], kind: 'channel_video_confirm', status: 'completed', result: { video }, error: null }, error: null, meta: null }),
        };
      }
      const assetsListMatch = url.match(/\/versions\/([^/]+)\/assets$/);
      if (assetsListMatch && (!init || init.method === undefined || init.method === 'GET')) {
        return { ok: true, status: 200, json: async () => ({ data: currentImages, error: null, meta: null }) };
      }
      const assetDeleteMatch = url.match(/\/channel-posts\/drafts\/[^/]+\/assets\/([^/]+)$/);
      if (assetDeleteMatch && init?.method === 'DELETE') {
        const imageId = assetDeleteMatch[1] as string;
        const result = opts.onImageDelete?.(imageId) ?? {
          status: 200, body: currentImages.filter((img) => img.image_id !== imageId).map((img, i) => ({ ...img, position: i })),
        };
        const ok = result.status < 400;
        if (ok) currentImages = result.body as typeof currentImages;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/assets/reorder` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { image_ids: string[] };
        const result = opts.onImageReorder?.(body.image_ids) ?? {
          status: 200,
          body: body.image_ids
            .map((id) => currentImages.find((img) => img.image_id === id))
            .filter((img): img is typeof currentImages[number] => img !== undefined)
            .map((img, i) => ({ ...img, position: i })),
        };
        const ok = result.status < 400;
        if (ok) currentImages = result.body as typeof currentImages;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        const result = opts.onSave?.(body) ?? { status: 201, body: { draft_id: DRAFT_ID, version_id: 'v2', version: 2 } };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/submit` && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        const result = opts.onSubmit?.(body) ?? { status: 200, body: { gate_id: 'g1', version_id: 'v1', content_sha256: 'h1', status: 'pending' } };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/publish` && init?.method === 'POST') {
        const result = opts.onPublish?.() ?? {
          status: 200, body: { permalink: 'https://threads.net/@x/1', external_id: 'media-1', published_at: '2026-09-04T00:00:00Z', version_id: 'v1', publication_id: 'pub-1' },
        };
        const ok = result.status < 400;
        if (opts.draftAfterPublish) currentDraftDetail = { ...currentDraftDetail, ...opts.draftAfterPublish };
        published = true;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/cancel-publish` && init?.method === 'POST') {
        const result = opts.onCancelPublish?.() ?? { status: 200, body: { command_id: 'cmd-1', status: 'cancelled', reason_code: 'CANCELLED_BY_HUMAN' } };
        const ok = result.status < 400;
        if (ok || result.status === 409) currentDraftDetail = { ...currentDraftDetail, ...opts.draftAfterCancelPublish };
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/cancel-scheduled` && init?.method === 'POST') {
        const result = opts.onCancelScheduled?.() ?? { status: 200, body: { command_id: 'cmd-1', status: 'cancelled', reason_code: null } };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/unpublish` && init?.method === 'POST') {
        const result = opts.onUnpublish?.() ?? { status: 200, body: { publication_id: 'pub-1', status: 'unpublished', external_id: 'media-1', unpublished_at: '2026-09-04T00:00:00Z' } };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/withdraw` && init?.method === 'POST') {
        const result = opts.onWithdraw?.() ?? { status: 200, body: { status: 'withdrawn', gate_id: null, gate_status: null } };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      const retryMatch = url.match(/\/channel-posts\/publication-commands\/([^/]+)\/retry$/);
      if (retryMatch && init?.method === 'POST') {
        const commandId = retryMatch[1] as string;
        const result = opts.onRetry?.(commandId) ?? { status: 200, body: { id: commandId, status: 'pending' } };
        const ok = result.status < 400;
        if (ok) currentDraftDetail = { ...currentDraftDetail, command_status: 'pending', ...opts.draftAfterRetry };
        else if (opts.draftAfterRejectedRetry) currentDraftDetail = { ...currentDraftDetail, ...opts.draftAfterRejectedRetry };
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url.startsWith(`/api/organizations/${ORG_ID}/publications/`) && url.endsWith('/insights')) {
        return { ok: true, status: 200, json: async () => ({ data: opts.insightSnapshots ?? [], error: null, meta: null }) };
      }
      // story #3517(Phase2·FE, BE #3865 조각①) — 댓글 목록. 기본값(옵션 생략)은
      // last_collected_at=null(uncollected) — 대부분 테스트가 이 스토리와 무관.
      if (url.startsWith(`/api/organizations/${ORG_ID}/publications/`) && url.endsWith('/comments/refresh') && init?.method === 'POST') {
        const result = opts.onCommentsRefresh?.() ?? { status: 200, body: { fetched: 0, deleted: 0, captured_at: '2026-09-05T12:00:00Z' } };
        const ok = result.status < 400;
        const headers = new Map(Object.entries(result.headers ?? {}));
        return {
          ok, status: result.status,
          headers: { get: (name: string) => headers.get(name) ?? null },
          json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body),
        };
      }
      if (url.startsWith(`/api/organizations/${ORG_ID}/publications/`) && url.endsWith('/comments')) {
        if (opts.commentsStatus && opts.commentsStatus >= 400) {
          return { ok: false, status: opts.commentsStatus, json: async () => ({ detail: 'boom' }) };
        }
        const raw = (commentReplyRetried && opts.commentsAfterReplyRetry) || opts.commentsResponse
          || { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 };
        // story #4290 — 답변 명령도 서버처럼 command_retryable(dead_letter · blocked → 참) · 테스트가 직접 주면 그 값.
        const data = {
          ...raw,
          comments: raw.comments.map((c) => (c.reply && !('command_retryable' in c.reply)
            ? { ...c, reply: { ...c.reply, command_retryable: c.reply.command_status === 'dead_letter' || c.reply.command_status === 'blocked' } }
            : c)),
        };
        return { ok: true, status: 200, json: async () => ({ data, error: null, meta: null }) };
      }
      // story #3517(BE #3867 조각②) — 댓글 「스토리로 전환」·「답변」.
      if (url.startsWith(`/api/organizations/${ORG_ID}/comments/`) && url.endsWith('/follow-ups') && init?.method === 'POST') {
        const parsedBody = JSON.parse(String(init.body ?? '{}'));
        const result = opts.onCommentFollowUp?.(parsedBody) ?? { status: 201, body: { story_id: 'story-1' } };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url.startsWith(`/api/organizations/${ORG_ID}/comments/`) && url.endsWith('/replies') && init?.method === 'POST') {
        const parsedBody = JSON.parse(String(init.body ?? '{}'));
        const result = opts.onCommentReplyDraft?.(parsedBody) ?? {
          status: 201,
          body: {
            id: 'reply-1', comment_id: 'c1', text: parsedBody.text, status: 'draft', gate_id: null,
            external_reply_id: null, external_reply_url: null, last_error: null, target_comment_state: null,
          },
        };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      // story #3544 조각⑧ — 단건 GET(prefill). '/submit'로 끝나는 POST 분기보다
      // 먼저 검사하면 안 된다(둘 다 '/replies/{id}'를 포함) — 이 분기는 GET·
      // '/submit'로 안 끝나는 경우만 잡도록 뒤에 둔다.
      if (url.includes('/replies/') && !url.endsWith('/submit') && (!init || init.method === undefined || init.method === 'GET')) {
        const result = opts.onCommentReplyGet?.() ?? {
          status: 200,
          body: { id: 'reply-1', comment_id: 'c1', text: '이전 답변 원문', status: 'failed', gate_id: 'gate-1', external_reply_id: null, external_reply_url: null, last_error: null, target_comment_state: null },
        };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      // story #3544(3517 조각③) — dead_letter 답변 「다시 보내기」(org 스코프
      // publication-commands/{id}/retry, channel-posts/publication-commands 쪽과
      // 다른 URL — handleRetryReply 전용 자리).
      if (url.match(/\/organizations\/[^/]+\/publication-commands\/[^/]+\/retry$/) && init?.method === 'POST') {
        commentReplyRetried = true;
        const result = opts.onCommentReplyRetry?.() ?? { status: 200, body: { id: 'cmd-1', status: 'pending' } };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      if (url.includes('/replies/') && url.endsWith('/submit') && init?.method === 'POST') {
        const result = opts.onCommentReplySubmit?.() ?? {
          status: 200,
          body: {
            id: 'reply-1', comment_id: 'c1', text: 'x', status: 'pending', gate_id: 'gate-1',
            external_reply_id: null, external_reply_url: null, last_error: null, target_comment_state: 'current',
          },
        };
        const ok = result.status < 400;
        return { ok, status: result.status, json: async () => (ok ? { data: result.body, error: null, meta: null } : result.body) };
      }
      throw new Error('unexpected fetch: ' + url + ' ' + (init?.method ?? 'GET'));
    }),
  );
}

// story #3556(§17-23③, PO 確定) — 영상 PUT은 fetch가 아니라 XHR로 나간다(진행률
// 이벤트 확보). jsdom의 실 XMLHttpRequest는 실 네트워크가 없어 그대로 못 쓴다 —
// send() 호출 즉시 progress 이벤트 1~2개를 합성해 쏘고 onload로 마무리하는 최소
// 가짜 클래스로 교체한다(fetch stubGlobal과 동형 관례).
function stubXhrForVideoUpload(opts: {
  status?: number; progressTicks?: number[]; networkError?: boolean; responseText?: string;
} = {}) {
  const progressTicks = opts.progressTicks ?? [50, 100];
  const status = opts.status ?? 200;
  // story #3577 — setRequestHeader 호출을 기록해 「Content-Type 정확히 1회·정확한
  // 값」을 pin할 수 있게(호출부/함수 둘 다 세팅하면 중복 호출로 드러난다).
  const setHeaderCalls: [string, string][] = [];
  const networkError = opts.networkError ?? false;
  const responseText = opts.responseText ?? '';
  class FakeXHR {
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    status = 0;
    responseText = '';
    open(_method: string, _url: string) {}
    setRequestHeader(k: string, v: string) { setHeaderCalls.push([k, v]); }
    send(_body: unknown) {
      for (const pct of progressTicks) this.upload.onprogress?.({ lengthComputable: true, loaded: pct, total: 100 });
      // story #3575(⑤) — networkError는 상태코드 자체가 안 잡히는 경로(DNS/CORS/
      // 연결 단절)를 흉내낸다 — onload가 아니라 onerror만 불린다.
      if (networkError) { this.onerror?.(); return; }
      this.status = status;
      this.responseText = responseText;
      this.onload?.();
    }
  }
  vi.stubGlobal('XMLHttpRequest', FakeXHR);
  return { setHeaderCalls };
}

describe('ChannelPostEditPage (story #3402 AC5/AC6)', () => {
  it('⭐로드된 버전의 text가 편집 필드에 채워진다', async () => {
    stubFetch({});
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const field = container.querySelector('[data-testid="channel-post-text-field"]') as HTMLTextAreaElement;
    expect(field.value).toBe('초안 본문입니다');
  });

  it('⭐AC6 — 글자 수는 channelTextLength(코드포인트)로 세고 어댑터 한도와 함께 보인다', async () => {
    stubFetch({ maxTextLength: 500 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-char-count"]')?.textContent).toContain('/ 500');
  });

  it('⭐AC6 — 한도 미선언(null)이면 "한도 미확認"으로 두되 초과 판정을 안 한다', async () => {
    stubFetch({ maxTextLength: null });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-char-count"]')?.textContent)
      .toContain(koMessages.content.channelPostsCharLimitUnknown);
    expect(container.querySelector('[data-testid="channel-post-submit-button"]')?.hasAttribute('disabled')).toBe(false);
  });

  it('⭐AC6 핵심 — 한도 초과 시 상신 버튼이 비활성화되고 비활성 사유가 버튼 밖에 보인다', async () => {
    stubFetch({ versions: [{ ...VERSION_1, text: 'x'.repeat(10) }], maxTextLength: 5 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]');
    expect(submitBtn?.hasAttribute('disabled')).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-over-limit-reason"]')).not.toBeNull();
  });

  it('저장 성공 — 성공 메시지가 보이고 버전 목록이 재조회된다', async () => {
    stubFetch({});
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const saveBtn = container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(container.textContent).toContain(koMessages.content.editSaved);
  });

  it('상신 성공 — 게이트 링크가 포함된 성공 메시지가 보인다', async () => {
    stubFetch({});
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    await flush();

    expect(container.textContent).toContain(koMessages.content.submitSuccess);
    expect(container.querySelector('a[href="/gates/g1"]')).not.toBeNull();
  });

  // story #3422 ②-d(페드루 PO "지금 이 세션에서 조각 하나" 지시, 2026-09-04 11:49Z) —
  // 예약 상신 버튼 실배선.
  function setScheduleInput(value: string) {
    const input = document.body.querySelector('[data-testid="channel-post-schedule-at-input"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('⭐예약 상신 — 다이얼로그를 거쳐 미래 시각을 확認하면 submit 요청에 scheduled_at이 실린다', async () => {
    let submittedBody: unknown = null;
    stubFetch({ onSubmit: (body) => { submittedBody = body; return { status: 200, body: { gate_id: 'g1', version_id: 'v1', content_sha256: 'h1', status: 'pending' } }; } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const scheduleBtn = container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement;
    await act(async () => {
      scheduleBtn.click();
    });
    await flush();

    const futureLocal = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16);
    await act(async () => {
      setScheduleInput(futureLocal);
    });
    const confirmBtn = document.body.querySelector('[data-testid="channel-post-schedule-at-confirm"]') as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });
    await flush();

    expect((submittedBody as { scheduled_at?: string } | null)?.scheduled_at).toBeTruthy();
    expect(container.textContent).toContain(koMessages.content.submitSuccess);
    // 성공하면 다이얼로그가 닫힌다.
    expect(document.body.querySelector('[data-testid="channel-post-schedule-at-dialog"]')).toBeNull();
  });

  it('⭐예약 상신 — 서버가 scheduled_at pydantic 422를 반환하면 다이얼로그가 안 닫히고 사람 문장을 보인다', async () => {
    stubFetch({
      onSubmit: () => ({
        status: 422,
        body: { detail: [{ loc: ['body', 'scheduled_at'], msg: 'Value error, scheduled_at은 현재 시각 이후여야 합니다', type: 'value_error' }] },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const scheduleBtn = container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement;
    await act(async () => {
      scheduleBtn.click();
    });
    await flush();

    const futureLocal = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16);
    await act(async () => {
      setScheduleInput(futureLocal);
    });
    const confirmBtn = document.body.querySelector('[data-testid="channel-post-schedule-at-confirm"]') as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });
    await flush();

    expect(document.body.querySelector('[data-testid="channel-post-schedule-at-dialog"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="channel-post-schedule-at-server-error"]')?.textContent)
      .toBe(koMessages.content.channelPostsScheduleAtServerErrorPastOrInvalid);
  });

  // story #3402·PR#3764/#3767(페드루 PO 정정 2026-09-04 02:00Z) — CHANNEL_POST_GATE_
  // ALREADY_HELD. AC10 12행 정본: ①best-effort로 상대 초안 GET drafts/{holding_draft_id}
  // 의 text_preview 우선 ②실패/부재 시 "Threads 초안 ····<holding_draft_id 앞4자>" 폴백
  // (connection_id 아님 — 그 초안을 쥔 다른 초안 전부가 같은 connection이라 식별력 0,
  // 링크 대상과 같은 식별자를 써야 문구와 링크가 같은 것을 가리킨다는 게 보인다).
  // "합치기" 문구가 없어야 한다(doc §5 각주 — 제품에 없는 동작을 권하지 않는다).
  function stubGateAlreadyHeld(holdingDraft: { text_preview: string | null } | undefined) {
    stubFetch({
      holdingDraft,
      onSubmit: () => ({
        status: 409,
        body: {
          error: {
            code: 'CHANNEL_POST_GATE_ALREADY_HELD', message: '…',
            holding_draft_id: 'd9', holding_channel: 'threads', holding_connection_id: 'conn12345',
          },
        },
      }),
    });
  }

  async function clickSubmit() {
    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    await flush();
  }

  it('⭐GATE_ALREADY_HELD best-effort 성공 — 상대 초안의 text_preview를 그대로 보인다(4자 폴백 아님)', async () => {
    stubGateAlreadyHeld({ text_preview: '마케팅 자동화가 실제로 아끼는 시간은…' });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    await clickSubmit();

    expect(container.textContent).toContain('마케팅 자동화가 실제로 아끼는 시간은…');
    expect(container.textContent).not.toContain('합치기');
    expect(container.querySelector('a[href="/content/channel-posts/d9"]')).not.toBeNull();
  });

  it('⭐GATE_ALREADY_HELD best-effort 실패/부재 — "Threads 초안 ····<holding_draft_id 4자>" 폴백(connection_id 아님)', async () => {
    stubGateAlreadyHeld(undefined); // 단건 GET 자체가 404(#3767 착지 전 구 계약 재현).
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    await clickSubmit();

    // holding_draft_id='d9' 앞 4자는 "d9"(2자뿐이라 slice(0,4)가 그대로 "d9") — 실 UUID
    // 환경에서는 4자가 온전히 나온다. 핵심은 connection_id('conn12345')의 "conn"이 아니라
    // holding_draft_id 쪽에서 왔다는 것이다.
    expect(container.textContent).toContain('Threads 초안 ····d9');
    expect(container.textContent).not.toContain('····conn');
    expect(container.textContent).not.toContain('합치기');
    expect(container.querySelector('a[href="/content/channel-posts/d9"]')).not.toBeNull();
  });

  // story #3402 ④(AC7/AC9) — 승인 카드.
  it('⭐AC9 — account_label이 있으면 그 값을 보인다', async () => {
    stubFetch({ accountLabel: 'Marketing Bot' });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-account-label"]')?.textContent).toBe('Marketing Bot');
  });

  // story #3671(3661 클래스 잔여, 페드루 PO 確定 2026-09-07) — account_id를 그대로
  // 쓰면 webhook류가 139자 URL로 문장을 무너뜨린다(3661과 동형 결함) — 채널명+연결
  // id 짧은 꼬리로 폴백한다(channelConnectionIdentityLabel, 새 낱말 0).
  it('⭐AC9 — account_label이 null이면 「채널명(…연결id 짧은 꼬리)」로 폴백한다(raw account_id 노출 0, 실제 8자 절단 확認)', async () => {
    // story #3671 CHANGES(유나 QA) — 기본 표본 'c1'(2자)은 「…뒤 8자」 절단이 안 재현된다
    // (2자를 slice(-8)해도 그대로 2자) — 36자 uuid 표본으로 실제 절단을 단언.
    const CONNECTION_UUID = 'a1b2c3d4-e5f6-4789-a0b1-c2d3e4f56789';
    stubFetch({ accountLabel: null, connectionId: CONNECTION_UUID, draftDetail: { connection_id: CONNECTION_UUID } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const label = container.querySelector('[data-testid="channel-post-account-label"]')?.textContent;
    expect(label).toBe(`Threads(…${CONNECTION_UUID.slice(-8)})`);
    expect(label).not.toContain('acct-1');
    expect(label).not.toContain(CONNECTION_UUID);
  });

  // story #3671 — 3661 원 재현 조건(webhook의 account_id=139자 URL) 그대로. 뮤테이션
  // 표적: setAccountLabel을 conn.account_label ?? conn.account_id로 되돌리면 이
  // 테스트가 RED(전체 URL이 그대로 서게 됨).
  it('⭐AC9 — webhook류(account_id가 URL)도 폴백이 짧은 꼬리만 보이고 URL 전체를 노출하지 않는다', async () => {
    // stubFetch의 connections mock은 channel을 항상 'threads' 고정 실어 — webhook
    // 케이스를 재현하려면 fetch mock을 여기서 직접 짠다(stubFetch 재사용 안 함).
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}`) {
          return { ok: true, status: 200, json: async () => ({ data: { ...DRAFT_DETAIL, channel: 'webhook' }, error: null, meta: null }) };
        }
        if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/versions`) {
          return { ok: true, status: 200, json: async () => ({ data: [VERSION_1], error: null, meta: null }) };
        }
        if (url === `/api/organizations/${ORG_ID}/channel-connections`) {
          return {
            ok: true, status: 200,
            json: async () => ({
              data: [{
                id: 'c1', channel: 'webhook', max_text_length: 500, account_label: null,
                account_id: 'https://example.com/webhook/callback?token=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_extra_padding_to_reach_139_chars_xxxxxxxxxxxxxxxxxxxxxxxxx',
                can_unpublish: true, unpublish_blocked_reason: null, status: 'active',
                image_formats: [], image_max_bytes: 0, image_aspect_max: 10, image_aspect_min: 0,
                image_width_min: 0, image_width_max: 0, image_color_space: 'sRGB', image_max_count: 0,
                image_required: false, video_max_bytes: 0, video_max_seconds: 0, video_min_seconds: 0,
                video_aspect_target: 0, video_aspect_tolerance: 0, video_codecs: [],
              }],
              error: null, meta: null,
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ data: null, error: null, meta: null }) };
      }),
    );
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const label = container.querySelector('[data-testid="channel-post-account-label"]')?.textContent;
    expect(label).not.toContain('https://example.com');
    expect(label).toContain('…');
  });

  it('⭐AC7 — 한도 잔량 조회 성공 시 남은 게시 수를 보인다', async () => {
    stubFetch({ limitOk: { quota_usage: 3, quota_total: 250 } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-limit"]')?.textContent).toBe('247 / 250');
  });

  it('⭐AC7 핵심 — 한도 조회 실패는 "0"이 아니라 조회 실패 상태로 보인다("모른다≠다르다")', async () => {
    stubFetch({ limitOk: false });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-limit"]')?.textContent)
      .toBe(koMessages.content.channelPostsLimitCheckFailed);
  });

  // story #3815 PR4 CHANGES(페드루 PO 決定 2026-09-12 15:17Z, 캡처 中 실측) —
  // YouTube엔 연결별 발행 횟수 한도 개념이 없고(BE get_publishing_limit=관대값
  // 자리표), 연결 카드가 이미 「오늘 사용량」(플랫폼 공유 units 축)을 보인다 —
  // 같은 사실을 다른 낱말·단위로 두 번 말하는 자리(「남은 게시」)를 숨긴다.
  it.each(['youtube', 'youtube_sandbox'])('%s 채널 — 「남은 게시」 줄 자체가 안 뜬다', async (channel) => {
    stubFetch({ limitOk: { quota_usage: 3, quota_total: 250 }, draftDetail: { channel } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-limit"]')).toBeNull();
  });

  it('threads 등 다른 채널은 「남은 게시」 줄이 그대로 뜬다(회귀 0)', async () => {
    stubFetch({ limitOk: { quota_usage: 3, quota_total: 250 }, draftDetail: { channel: 'threads' } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-limit"]')?.textContent).toBe('247 / 250');
  });

  // 카디르 QA(2026-09-04)·유나 정밀화 — 승인 카드의 게이트 상태는 이제 목록과 같은
  // deriveChannelPostView(post-status.ts 5상태 파생 재사용)를 통과한다 — 라벨도
  // post-status.ts::contentPostStatusLabelKey(StatusChip과 동일 출처)를 그대로 쓴다.
  it('⭐게이트 상태 — gate_status=null(진짜 게이트 없음)이면 "초안" 라벨로 보인다(5상태 파생 재사용, contentStatusDraft)', async () => {
    stubFetch({ draftDetail: { gate_status: null, reapproval_required: null } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-gate-status"]')?.textContent)
      .toBe(koMessages.content.contentStatusDraft);
  });

  it('⭐AC2 핵심 — gate_status 계약 필드 자체가 없으면(키 부재, "모른다") "—"를 보인다(gate_status===null=상신 없음과 구별)', async () => {
    stubFetch({ omitGateStatusKey: true });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-gate-status"]')?.textContent)
      .toBe(koMessages.content.originAuthorUnknown);
  });

  it('⭐게이트 상태 — pending+reapproval_required=true면 "재승인 필요" 라벨로 보인다', async () => {
    stubFetch({ draftDetail: { gate_status: 'pending', reapproval_required: true } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-gate-status"]')?.textContent)
      .toBe(koMessages.content.contentStatusReapprovalNeeded);
  });

  // story #3614 갭(PO 確定 2026-09-11) — withdrawn은 게이트 파생값(view.status)보다
  // 우선한다. 게이트가 없거나(gate_status:null, "초안"으로 접힘) 폐기 前에 이미
  // 반려됐거나(rejected류 남은 잔상) 무관하게 항상 「폐기됨」이어야 종결·재상신
  // 불가라는 사실을 사람이 오독하지 않는다.
  it('⭐AC4 갭 — draft_status=withdrawn이면 gate_status가 null(=평소 "초안")이어도 「폐기됨」 라벨이 우선한다', async () => {
    stubFetch({ draftDetail: { draft_status: 'withdrawn', gate_status: null, reapproval_required: null, can_withdraw: false } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-gate-status"]')?.textContent)
      .toBe(koMessages.content.channelPostsWithdrawnStatusLabel);
    expect(container.querySelector('[data-testid="channel-post-gate-status"]')?.textContent)
      .not.toBe(koMessages.content.contentStatusDraft);
  });

  it('⭐AC8 — tagged_link_preview가 있으면 그대로 보인다', async () => {
    stubFetch({ versions: [{ ...VERSION_1, tagged_link_preview: '본문\n\nhttps://x?utm_source=threads' }] });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-tagged-link-preview"]')?.textContent)
      .toContain('utm_source=threads');
  });

  it('⭐AC8 — tagged_link_preview가 null(link_url 없음)이면 그 줄 자체가 안 보인다', async () => {
    stubFetch({ versions: [{ ...VERSION_1, tagged_link_preview: null }] });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-tagged-link-preview"]')).toBeNull();
  });

  // story #3679(3656 후속) — 훅 축은 tagged_link_preview와 달리 값이 없어도 줄 자체는
  // 항상 그린다(insights-board group-rows와 같은 사실 표현, 뮤테이션 표적).
  it('⭐3679 — hook_key가 있으면 그 값이 보인다', async () => {
    stubFetch({ versions: [{ ...VERSION_1, hook_key: 'hook-A' }] });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-hook-key"]')?.textContent).toBe('hook-A');
  });

  it('⭐3679 — hook_key가 null이면 insights-board와 같은 미태깅 낱말(「미분류」)이 보인다', async () => {
    stubFetch({ versions: [{ ...VERSION_1, hook_key: null }] });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-hook-key"]')?.textContent)
      .toBe(koMessages.docs.indexCategoryUncategorized);
  });

  // story #3402 PR2(T7/T9) — 발행됨/부분성공/실패 표시(발행 버튼 배선은 다음 조각).
  it('⭐T7 — publication_status=published+permalink — 재진입해도 permalink·published_at·external_id가 보인다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://threads.net/@x/1', external_id: 'media-1',
        published_at: '2026-09-04T00:00:00Z', publication_id: 'pub-1',
      },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const info = container.querySelector('[data-testid="channel-post-published-info"]');
    expect(info).not.toBeNull();
    expect(container.querySelector('a[href="https://threads.net/@x/1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-external-id"]')?.textContent).toBe('media-1');
  });

  // story #3568(유나 24회차 실측·§17-15, 페드루 PO 確定 2026-09-06) — 발행 성공 뒤
  // 비활성 발행 버튼 사유가 "승인된 최신 버전에서만…"(publishDisabledReason)으로
  // 떨어지던 결함. site-posts(content/[draftId]/page.test.tsx:773)와 동형 pin —
  // published면 publishDisabledReasonAlreadyPublished, 옛 문장은 음성 대조.
  it('⭐발행됨(published) — 비활성 사유가 「이미 발행됐습니다」이지 「승인된 최신 버전」이 아니다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://threads.net/@x/1', external_id: 'media-1',
        published_at: '2026-09-04T00:00:00Z', publication_id: 'pub-1',
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const reason = container.querySelector('[data-testid="channel-post-publish-disabled-reason"]')?.textContent;
    expect(reason).toBe('이미 발행됐어요 — 다시 발행할 새 내용이 없어요.');
    expect(reason).not.toContain('승인된 최신 버전');
  });

  it('⭐T9 — publication_status=container_created(부분 성공) — "이어서 발행" 안내가 보인다(발행됨 카드는 안 보임)', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', publication_status: 'container_created' },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-partial-success-notice"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-published-info"]')).toBeNull();
    // doc §4-1/§17-4 — 부분 성공의 기본 행동은 "다시"가 아니라 "이어서 발행"이다(처음부터
    // 하면 컨테이너가 하나 더 생겨 같은 글이 두 번 나갈 수 있다).
    expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).textContent)
      .toBe(koMessages.content.channelPostsPublishContinueCta);
  });

  // story #3815(페드루 PO CHANGES 2, 2026-09-12 17:58Z/18:01Z) — quota 표본 행은
  // publication_status='container_created'(partialSuccess)인데 command_status가
  // dead_letter로 그 위에 실패 배지도 같이 선다(배포 82 픽셀 2d6b2e4e). 실패 배지의
  // 「다시 시도」와 이 배너·버튼이 같은 게이트(command_reason_reset_at)를 공유해야
  // "재시도는 막혔는데 이어서 발행은 유도"하는 두 세계가 안 남는다. 뮤테이션 대상:
  // blockedByReasonReset 게이트를 걷으면 아래 두 테스트가 RED여야 한다.
  it('⭐CHANGES 2 — partialSuccess ∧ command_reason_reset_at이 미래 — 배너가 사실형(이어서 발행하세요 대신)+버튼 비활성', async () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', publication_status: 'container_created',
        command_status: 'dead_letter', command_reason_code: 'YOUTUBE_QUOTA_EXCEEDED',
        command_reason_reset_at: future,
      },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-partial-success-notice"]')?.textContent)
      .toBe(koMessages.content.channelPostsPartialSuccessNoticeBlockedByReset);
    expect(container.textContent).not.toContain(koMessages.content.channelPostsPartialSuccessNotice);
    const publishBtn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    expect(publishBtn.disabled).toBe(true);
  });

  it('⭐CHANGES 2 양성대조 — partialSuccess ∧ command_reason_reset_at이 이미 지남 — 배너·버튼 둘 다 정상(회귀 0)', async () => {
    const past = new Date(Date.now() - 1000).toISOString();
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', publication_status: 'container_created',
        command_status: 'dead_letter', command_reason_code: 'YOUTUBE_QUOTA_EXCEEDED',
        command_reason_reset_at: past,
      },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-partial-success-notice"]')?.textContent)
      .toBe(koMessages.content.channelPostsPartialSuccessNotice);
    const publishBtn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    expect(publishBtn.disabled).toBe(false);
    expect(publishBtn.textContent).toBe(koMessages.content.channelPostsPublishContinueCta);
  });

  // 페드루 PO 리뷰 nit(2026-09-04) — partialSuccess와 isRepublish가 동시에 참인 경우
  // (과거 발행 이력이 있는데 그 뒤 재승인된 새 버전을 다시 발행 시도했다가 부분 성공에
  // 걸린 것 — 둘 다 실제로 나올 수 있는 조합). 라벨 우선순위(partialSuccess가 이김)를 pin.
  // 이 테스트를 작성하다가 자체 발견 — published_body_sha256이 인터페이스엔 있었는데
  // view 계산에 실제로 안 넘어가고 있어(위 handlePublish 근처 수정 참고) isRepublish가
  // 이 화면에서 원래 절대 안 켜지고 있었다 — 그 자리를 이 테스트가 pin한다.
  it('⭐T9 우선순위 — partialSuccess&&isRepublish 둘 다 참이어도 "이어서 발행"이 이긴다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'new', body_sha256: 'new',
        published_body_sha256: 'old', published_at: '2026-09-01T00:00:00Z',
        publication_status: 'container_created',
      },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).textContent)
      .toBe(koMessages.content.channelPostsPublishContinueCta);
  });

  // story #3560(3560 FE PR 동승, 페드루 PO 지적 2026-09-06) — site-posts:1538과 동형
  // (자매 화면 전수의 유일한 잔여). 발행 중 라벨이 isRepublish를 안 봐 재발행 진행
  // 중에도 항상 "발행 중…"으로 떴다.
  it('⭐재발행 진행 중 — 버튼 라벨이 "발행 중…"이 아니라 "재발행 중…"이다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'new', body_sha256: 'new',
        published_body_sha256: 'old', published_at: '2026-09-01T00:00:00Z',
        publication_status: 'published', permalink: 'https://x',
      },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const publishBtn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    expect(publishBtn.textContent).toBe(koMessages.content.publishRepublishCta);

    // publish fetch를 진짜로 붙들어 둔다(mid-flight 상태를 실측 — stubFetch onPublish는
    // 동기 반환이라 그냥 클릭만으론 act()가 완주까지 다 흘려보내 버린다).
    let resolvePublish!: (v: { ok: boolean; status: number; json: () => Promise<unknown> }) => void;
    const pending = new Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>((resolve) => {
      resolvePublish = resolve;
    });
    vi.mocked(global.fetch).mockImplementationOnce(() => pending as unknown as Promise<Response>);

    await act(async () => { publishBtn.click(); });
    expect(publishBtn.textContent).toBe(koMessages.content.publishRepublishingCta);
    expect(publishBtn.textContent).not.toBe(koMessages.content.publishPendingCta);

    await act(async () => {
      resolvePublish({
        ok: true, status: 200,
        json: async () => ({ data: { permalink: 'https://x', external_id: 'media-1', published_at: '2026-09-06T00:00:00Z', version_id: 'v2' }, error: null, meta: null }),
      });
    });
  });

  it('⭐publication_status=failed — 실패 안내가 보인다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', publication_status: 'failed', error_code: 'CHANNEL_PUBLISH_PROVIDER_ERROR' },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-publication-failed-notice"]')).not.toBeNull();
  });

  it('publication_status=null(발행 이력 없음) — 발행/부분성공/실패 블록이 전부 안 보인다(회귀 방지)', async () => {
    stubFetch({ draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', publication_status: null } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-published-info"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-partial-success-notice"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-publication-failed-notice"]')).toBeNull();
  });

  // ===== story #4015 — publicationFailed 알림: 실패 신호 정확히 1개(§③ 색↔사람 할 일) =====
  const FAILED = { gate_status: 'approved', sealed_content_sha256: 'h1', publication_status: 'failed' as const };

  // AC4(CHANGES 1) — 조합을 손으로 적지 않는다. CommandStatus·FailureKind 값을 «완전 열거»
  // Record로 받아(값이 늘면 이 Record가 컴파일 실패 → 조합을 반드시 추가하게) ×
  // processing_kind × canPublish 곱으로 전수. publication_status='failed'인 모든 조합에서
  // 실패 신호(배지 · publicationFailed 알림 · 컨테이너 대기 알림)가 «정확히 1개»여야 한다.
  // (일부 조합 — 예: dead_letter+awaiting_container — 은 서버가 dead_letter 전이 시
  // processing_kind를 null로 되돌려 «서버상 도달 불가»다. 방어로 전수에 그대로 포함해,
  // 그런 조합이 혹시 와도 신호가 1개로 유지됨을 보장한다.)
  const COMMAND_STATUS_ALL: Record<CommandStatus, true> = {
    pending: true, in_progress: true, completed: true, blocked: true, dead_letter: true, voided: true, cancelled: true,
    blocked_unapproved: true, // story #4264 ④
  };
  // story #4262 — `not_sent`(확실히 안 나감) 추가. 전수 곱에 그대로 들어간다.
  // story #4305 — `paused`(조직 외부 발행 일시 중지) 추가.
  const FAILURE_KIND_ALL: Record<FailureKind, true> = { connection: true, needs_check: true, transient: true, not_sent: true, paused: true };
  const CS_VALUES: (CommandStatus | null)[] = [null, ...(Object.keys(COMMAND_STATUS_ALL) as CommandStatus[])];
  const FK_VALUES: (FailureKind | 'unknown_kind_zzz' | null)[] = [null, ...(Object.keys(FAILURE_KIND_ALL) as FailureKind[]), 'unknown_kind_zzz'];
  const PK_VALUES: (string | null)[] = [null, 'awaiting_container'];
  const CP_VALUES = [true, false]; // canPublish: 해시 일치/불일치
  const SIGNAL_PRODUCT = CS_VALUES.flatMap((cs) =>
    FK_VALUES.flatMap((fk) => PK_VALUES.flatMap((pk) => CP_VALUES.map((cp) => ({ cs, fk, pk, cp })))),
  );

  it.each(SIGNAL_PRODUCT)(
    'AC4 실패 신호 정확히 1개 — command_status=$cs · failure_kind=$fk · processing_kind=$pk · canPublish=$cp',
    async ({ cs, fk, pk, cp }) => {
      stubFetch({
        draftDetail: { ...FAILED, body_sha256: cp ? 'h1' : 'h2', command_status: cs, failure_kind: fk, processing_kind: pk },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const signals = [
        container.querySelector('[data-testid="channel-post-failure-badge"]'),
        container.querySelector('[data-testid="channel-post-publication-failed-notice"]'),
        container.querySelector('[data-testid="channel-post-awaiting-container-notice"]'),
      ].filter(Boolean);
      expect(signals.length).toBe(1);
    },
  );

  // AC3 — 배지 없는 조합의 «참인» 문장(자동 약속은 pending에만·중립 role=status).
  it.each([
    { over: { command_status: 'cancelled' }, key: 'channelPostsPublicationFailedCancelledNotice' },
    { over: { command_status: 'pending' }, key: 'channelPostsPublicationFailedPendingRetryNotice' },
    { over: { command_status: 'in_progress' }, key: 'channelPostsPublicationFailedInProgressNotice' },
    { over: { command_status: 'completed' }, key: 'channelPostsPublicationFailedNotice' }, // 도달 불가 폴백
  ])('AC3 배지 없는 조합 문장 — command_status=$over.command_status', async ({ over, key }) => {
    stubFetch({ draftDetail: { ...FAILED, ...over } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const notice = container.querySelector('[data-testid="channel-post-publication-failed-notice"]');
    expect(notice?.getAttribute('role')).toBe('status'); // 경고색 아님
    expect(notice?.textContent).toBe((koMessages.content as Record<string, string>)[key]);
    expect(container.querySelector('[data-testid="channel-post-failure-badge"]')).toBeNull();
  });

  // CHANGES 2 — null·canPublish 안내는 «없는 「다시 발행」»을 지어내지 않고 실제 발행 버튼과
  // 같은 키로 이름을 끼운다. 두 갈래(isRepublish false/true)에서 «안내 속 이름 == 버튼 텍스트».
  const republishTemplate = koMessages.content.channelPostsPublicationFailedRepublishNotice;
  it.each([
    { name: 'isRepublish=false(발행)', over: { body_sha256: 'h1', command_status: null }, label: koMessages.content.publishCta },
    { name: 'isRepublish=true(재발행)', over: { body_sha256: 'h1', command_status: null, published_at: '2026-09-10T00:00:00Z', published_body_sha256: 'hp' }, label: koMessages.content.publishRepublishCta },
  ])('CHANGES 2 안내 속 이름 == 발행 버튼 텍스트 — $name', async ({ over, label }) => {
    stubFetch({ draftDetail: { ...FAILED, ...over } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const button = container.querySelector('[data-testid="channel-post-publish-button"]');
    const notice = container.querySelector('[data-testid="channel-post-publication-failed-notice"]');
    expect(button?.textContent).toBe(label); // 두 갈래에서 실제 버튼 라벨이 갈린다
    expect(notice?.textContent).toBe(republishTemplate.replace('{action}', label)); // 안내 이름 == 버튼 텍스트
  });

  it('양성대조 — 어느 조합에서도 옛 blanket 「이어서 처리」 문구는 화면에 0', async () => {
    stubFetch({ draftDetail: { ...FAILED, command_status: 'dead_letter' } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    // dead_letter는 배지 조합 → 알림 없음. 옛 분기로 되돌리면 여기 알림이 다시 떠 RED.
    expect(container.querySelector('[data-testid="channel-post-publication-failed-notice"]')).toBeNull();
    expect(container.textContent ?? '').not.toContain('이어서 처리');
  });

  // story #3402 PR2 ②-a(AC5·doc §5) — 발행/발행 취소 버튼 게이팅(API 배선은 ②-b, 이
  // 조각에선 버튼이 실제 호출을 하지 않는다 — onClick 미배선).
  it('⭐canPublish=true(승인+해시일치) — 발행 버튼이 활성화되고 비활성 사유가 안 보인다', async () => {
    stubFetch({ draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-publish-disabled-reason"]')).toBeNull();
  });

  it('⭐canPublish=false(초안, 아직 승인 전) — 발행 버튼이 비활성화되고 사유가 버튼 밖에 보인다', async () => {
    stubFetch({ draftDetail: { gate_status: null } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-publish-disabled-reason"]')).not.toBeNull();
    // AC5 — 비활성 사유 문구가 버튼 "라벨 안"이 아니라 별도 엘리먼트(버튼 밖)에 있다.
    expect(btn.textContent).not.toContain(koMessages.content.publishDisabledReason);
  });

  // 페드루 PO 판정(2026-09-04 05:37Z) — unpublish 엔드포인트가 BE에 없어(grep 0건)
  // 게이팅만 선 죽은 버튼을 표면에 두지 않는다. canUnpublish 변수는 BE 선행(PR#3769
  // 뒤)이 착지하면 이 자리를 다시 켜는 용도로 남겨 두되, 지금은 role·publication_status
  // 어떤 조합이어도 버튼 자체가 렌더되지 않아야 한다.
  // story #3426(BE #3419 착지) — PR2에서 렌더 보류했던 회수 버튼을 복원. 기본 stubFetch는
  // canUnpublish=true·role='owner'라 활성 상태로 뜬다.
  it('⭐회수 버튼 — publication_status=published+owner+연결 can_unpublish=true면 활성화된다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    const btn = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')).toBeNull();
  });

  // story #3458(유나 4회차 2차 발견) — 연결이 expired인데 can_unpublish=true(어댑터
  // 성질)만 보고 회수 버튼을 열어 누르면 401이 났다. connection.status도 같이 봐야 한다.
  it('⭐회수 버튼 — 연결이 expired면 can_unpublish=true여도 비활성 + 사유(연결 화면 링크 포함)가 뜬다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      connectionStatus: 'expired',
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.disabled).toBe(true);
    const reason = container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]');
    expect(reason?.textContent).toBe(koMessages.content.channelPostsUnpublishConnectionNotActive.replace(/<\/?link>/g, ''));
    expect(reason?.querySelector('a')?.getAttribute('href')).toBe('/organization/channels');
  });

  it('회수 버튼 — 연결이 active면(기본값) 사유가 안 뜨고 활성 상태를 유지한다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      connectionStatus: 'active',
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')).toBeNull();
  });

  it('⭐회수 버튼 — publication_status가 published가 아니면 렌더되지 않는다', async () => {
    stubFetch({ draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1', publication_status: null } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-unpublish-button"]')).toBeNull();
  });

  // 페드루 PO nit(2026-09-04 09:07Z) — 연결 조회 실패로 unpublishGate가 "모른다"(undefined)
  // 로 남으면 버튼은 비활성인데 사유가 없었다(AC1 "사유는 버튼 밖" 위반). role은 owner라
  // 통과했지만 연결 판정 자체를 못 받아 그 사유가 떠야 한다.
  it('⭐회수 버튼 — 연결 조회 실패(unpublishGate=모른다)면 비활성화되고 "확認하지 못했습니다" 사유가 보인다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      connectionsOk: false,
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    const btn = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')?.textContent)
      .toBe(koMessages.content.channelPostsUnpublishGateUnknown);
  });

  it('⭐회수 버튼 — role=member면 비활성화되고 owner/admin 전용 사유가 보인다', async () => {
    useDashboardContextMock.mockReturnValue({ orgId: ORG_ID, orgMemberships: [], projectMemberships: [], role: 'member' });
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    const btn = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')?.textContent)
      .toBe(koMessages.content.channelPostsCancelUnpublishOwnerOrAdminOnly);
  });

  it('⭐회수 버튼 — unpublish_blocked_reason=unsupported면 버튼도 사유도 렌더되지 않는다(§17-11 대상 아님)', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      canUnpublish: false, unpublishBlockedReason: 'unsupported',
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-unpublish-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')).toBeNull();
  });

  it('⭐회수 버튼 — unpublish_blocked_reason=scope_insufficient+owner면 "연결을 다시 하면" 문구가 보인다(doc §17-11 정본)', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      canUnpublish: false, unpublishBlockedReason: 'scope_insufficient',
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    const btn = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    // story #3458 — owner 문구엔 이제 /organization/channels 인라인 링크가 있다(태그는
    // 렌더된 textContent에 안 남는다).
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')?.textContent)
      .toBe(koMessages.content.channelPostsUnpublishScopeInsufficientOwner.replace(/<\/?link>/g, ''));
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')?.getAttribute('data-unpublish-reason'))
      .toBe('scope_insufficient');
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"] a')?.getAttribute('href'))
      .toBe('/organization/channels');
  });

  // 카디르 QA 지적(2026-09-04 09:02Z) — 이전 판 테스트명이 단언과 반대였다("member면
  // owner에게 요청 문구"라 적었지만 실제 단언은 OwnerOrAdminOnly). member는 owner/admin
  // 게이팅이 scope_insufficient보다 먼저 걸려 §17-11 role 문구 자체가 안 뜬다 — 이름을
  // 실제 동작대로 정정한다.
  it('⭐회수 버튼 — unpublish_blocked_reason=scope_insufficient+member면 role 게이팅이 먼저 걸려 owner/admin 전용 사유가 보인다(§17-11 role분기 문구 자체는 안 뜸)', async () => {
    useDashboardContextMock.mockReturnValue({ orgId: ORG_ID, orgMemberships: [], projectMemberships: [], role: 'member' });
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      canUnpublish: false, unpublishBlockedReason: 'scope_insufficient',
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')?.textContent)
      .toBe(koMessages.content.channelPostsCancelUnpublishOwnerOrAdminOnly);
  });

  // 카디르 QA 지적 — §17-11 role 분기 문구가 실제로 렌더되는 경로(role=owner/admin이면서
  // scope_insufficient)가 테스트 0건이었다. admin으로 그 실렌더 경로를 pin한다.
  it('⭐회수 버튼 — unpublish_blocked_reason=scope_insufficient+admin이면(role게이팅 통과) "요청" 문구가 실제로 렌더된다(doc §17-11 정본, non-owner 분기)', async () => {
    useDashboardContextMock.mockReturnValue({ orgId: ORG_ID, orgMemberships: [], projectMemberships: [], role: 'admin' });
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      canUnpublish: false, unpublishBlockedReason: 'scope_insufficient',
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    // admin은 canUnpublish(role게이팅)를 통과하므로 §17-11 role분기 문구가 실제로 뜬다 —
    // role==='owner'가 아니므로 member쪽 문구(요청)가 나온다(admin도 재연결 owner전용이라
    // "요청" 갈래 — 페이지 코드가 role==='owner'만 owner문구, 그 외 전부 요청문구).
    expect(container.querySelector('[data-testid="channel-post-unpublish-disabled-reason"]')?.textContent)
      .toBe(koMessages.content.channelPostsUnpublishScopeInsufficientNonOwner);
  });

  // story #3614(Phase2·BE+FE, 페드루 PO 確定 2026-09-07) — 초안 폐기(withdraw).
  // CHANGES(유나 재판정, 페드루 PO 채택) — 이웃 can_unpublish와 동형 정책: FE는
  // BE가 계산한 can_withdraw 하나만 보고 버튼을 그린다(org_id/author 비교를
  // FE가 직접 하지 않는다).
  it('⭐폐기 버튼 — can_withdraw=true면 보인다', async () => {
    stubFetch({ draftDetail: { can_withdraw: true } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-withdraw-button"]')).not.toBeNull();
  });

  it('⭐폐기 버튼 — can_withdraw=false면 버튼이 안 보인다(이미 withdrawn·발행됨·권한 없음 등 서버 판정 무엇이든)', async () => {
    stubFetch({ draftDetail: { can_withdraw: false } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-withdraw-button"]')).toBeNull();
  });

  it('⭐폐기 버튼 — can_withdraw 필드 자체가 없으면(구버전 BE 응답 등) 안전 쪽으로 안 보인다', async () => {
    // draftDetail override가 얕은 병합이라(DRAFT_DETAIL 기본값 can_withdraw=true가
    // 살아남음) 명시적으로 undefined를 실어 필드 부재를 재현한다.
    stubFetch({ draftDetail: { can_withdraw: undefined as unknown as boolean } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-withdraw-button"]')).toBeNull();
  });

  it('⭐폐기 — 확認 다이얼로그를 거쳐 성공하면 완료 배너가 뜨고 버튼이 사라진다', async () => {
    let withdrawCalled = false;
    stubFetch({
      draftDetail: { draft_status: 'draft', published_at: null },
      onWithdraw: () => { withdrawCalled = true; return { status: 200, body: { status: 'withdrawn', gate_id: null, gate_status: null } }; },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-withdraw-button"]') as HTMLButtonElement;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    const what = document.body.querySelector('[data-testid="channel-post-withdraw-confirm-what"]');
    const reversible = document.body.querySelector('[data-testid="channel-post-withdraw-confirm-reversible"]');
    expect(what?.textContent).toBe(koMessages.content.channelPostsWithdrawConfirmWhat);
    expect(reversible?.textContent).toBe(koMessages.content.channelPostsWithdrawConfirmReversible);
    expect(what).not.toBe(reversible);

    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsWithdrawConfirmAction);
    expect(confirmButton).not.toBeUndefined();
    await act(async () => { confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(withdrawCalled).toBe(true);
    expect(container.textContent).toContain(koMessages.content.channelPostsWithdrawSuccess);
    expect(container.querySelector('[data-testid="channel-post-withdraw-button"]')).toBeNull();
  });

  it('⭐폐기 확認 다이얼로그 취소 — 버튼 접근 이름="취소"·클릭해도 withdraw 미호출', async () => {
    let withdrawCalled = false;
    stubFetch({
      draftDetail: { draft_status: 'draft', published_at: null },
      onWithdraw: () => { withdrawCalled = true; return { status: 200, body: { status: 'withdrawn', gate_id: null, gate_status: null } }; },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-withdraw-button"]') as HTMLButtonElement;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    // story #3641 — cancelBtn?.dispatchEvent가 옵셔널 체이닝이라 키 삭제·라벨 되돌림이
    // undefined로 조용히 통과하는 함정을 재시도 자리에서 이미 잡았다(page.test.tsx의
    // «다시 시도할까요?» 테스트) — 같은 함정을 여기서도 toBeDefined()로 먼저 막는다.
    const cancelBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.common.cancel);
    expect(cancelBtn).toBeDefined();
    await act(async () => { cancelBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(withdrawCalled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-withdraw-button"]')).not.toBeNull();
  });

  // story #3608(유나 §22-18 ④-2) 규격 — pending 中 "..." 금지.
  it('⭐폐기 pending 中 — 버튼 보이는 글자가 "..." 없이 "폐기 중…"으로 바뀐다', async () => {
    let resolveWithdraw!: () => void;
    const pending = new Promise<void>((resolve) => { resolveWithdraw = resolve; });
    stubFetch({
      draftDetail: { draft_status: 'draft', published_at: null },
      onWithdraw: () => { void pending; return { status: 200, body: { status: 'withdrawn', gate_id: null, gate_status: null } }; },
    });
    // stubFetch의 onWithdraw는 동기 반환이라 pending 상태를 직접 잡을 수 없다 — fetch
    // 자체를 감싸 이 한 호출만 지연시킨다(unpublish류 다른 테스트들과 달리 이 파일
    // stubFetch가 지연 mock을 직접 지원하지 않아 여기서만 얇게 우회).
    const globalFetch = globalThis.fetch;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      const url = String(args[0]);
      if (url.endsWith('/withdraw') && (args[1] as RequestInit | undefined)?.method === 'POST') {
        await pending;
      }
      return globalFetch(...args);
    }) as typeof fetch;
    try {
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const trigger = container.querySelector('[data-testid="channel-post-withdraw-button"]') as HTMLButtonElement;
      await act(async () => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsWithdrawConfirmAction);
      await act(async () => { confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();

      const pendingBtn = container.querySelector('[data-testid="channel-post-withdraw-button"]') as HTMLButtonElement;
      expect(pendingBtn.textContent).not.toContain('...');
      expect(pendingBtn.textContent).toBe(koMessages.content.channelPostsWithdrawing);
      resolveWithdraw();
      await flush();
    } finally {
      globalThis.fetch = globalFetch;
    }
  });

  it('⭐폐기 실패(403 CHANNEL_POST_WITHDRAW_FORBIDDEN) — 권한 없음 문구가 보인다', async () => {
    stubFetch({
      draftDetail: { draft_status: 'draft', published_at: null },
      onWithdraw: () => ({ status: 403, body: { detail: { code: 'CHANNEL_POST_WITHDRAW_FORBIDDEN', message: '권한 없음' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const trigger = container.querySelector('[data-testid="channel-post-withdraw-button"]') as HTMLButtonElement;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsWithdrawConfirmAction);
    await act(async () => { confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    expect(container.textContent).toContain(koMessages.content.errorChannelWithdrawForbidden);
    // 버튼은 그대로 남아 있다(폐기가 실제로 안 됐으므로).
    expect(container.querySelector('[data-testid="channel-post-withdraw-button"]')).not.toBeNull();
  });

  it('⭐폐기 실패(409 CHANNEL_POST_DRAFT_ALREADY_PUBLISHED) — 이미 발행됨 문구가 보인다', async () => {
    stubFetch({
      draftDetail: { draft_status: 'draft', published_at: null },
      onWithdraw: () => ({ status: 409, body: { detail: { code: 'CHANNEL_POST_DRAFT_ALREADY_PUBLISHED', message: '이미 발행됨' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const trigger = container.querySelector('[data-testid="channel-post-withdraw-button"]') as HTMLButtonElement;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsWithdrawConfirmAction);
    await act(async () => { confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    expect(container.textContent).toContain(koMessages.content.errorChannelDraftAlreadyPublished);
  });

  // story #3426 — 예약 취소 버튼.
  it('⭐예약 취소 버튼 — command_status=pending이면 활성화된다(owner)', async () => {
    stubFetch({ draftDetail: { gate_status: 'pending', reapproval_required: false, command_status: 'pending' } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    const btn = container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.disabled).toBe(false);
  });

  it.each(['blocked', 'dead_letter'])('⭐예약 취소 버튼 — command_status=%s도 렌더된다', async (status) => {
    stubFetch({ draftDetail: { gate_status: 'pending', reapproval_required: false, command_status: status } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]')).not.toBeNull();
  });

  it.each(['completed', 'cancelled', 'voided', 'in_progress'])('⭐예약 취소 버튼 — command_status=%s면 렌더되지 않는다(이미 나갔거나 끝난 것)', async (status) => {
    stubFetch({ draftDetail: { gate_status: 'pending', reapproval_required: false, command_status: status } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]')).toBeNull();
  });

  it('⭐예약 취소 버튼 — role=member면 비활성화되고 owner/admin 전용 사유가 보인다', async () => {
    useDashboardContextMock.mockReturnValue({ orgId: ORG_ID, orgMemberships: [], projectMemberships: [], role: 'member' });
    stubFetch({ draftDetail: { gate_status: 'pending', reapproval_required: false, command_status: 'pending' } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    const btn = container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-cancel-scheduled-disabled-reason"]')?.textContent)
      .toBe(koMessages.content.channelPostsCancelUnpublishOwnerOrAdminOnly);
  });

  // story #3426 ①-c — 예약 취소 클릭→ConfirmDialog→성공, 리로드 없이 command_status 갱신.
  it('⭐예약 취소 — 확認 다이얼로그를 거쳐 성공하면 리로드 없이 취소 버튼이 사라진다', async () => {
    let cancelCalled = false;
    stubFetch({
      draftDetail: { gate_status: 'pending', reapproval_required: false, command_status: 'pending' },
      onCancelScheduled: () => { cancelCalled = true; return { status: 200, body: { command_id: 'cmd-1', status: 'cancelled', reason_code: null } }; },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]') as HTMLButtonElement;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    // ConfirmDialog는 Portal이라 document.body에 뜬다(content/[draftId]/page.test.tsx와 동형).
    // 카디르 QA①·유나 §8 — "무엇이 멈추나"·"되돌릴 수 있나"가 서로 다른 노드인지 확인.
    const what = document.body.querySelector('[data-testid="channel-post-cancel-scheduled-confirm-what"]');
    const reversible = document.body.querySelector('[data-testid="channel-post-cancel-scheduled-confirm-reversible"]');
    expect(what?.textContent).toBe(koMessages.content.channelPostsCancelScheduledConfirmWhat);
    expect(reversible?.textContent).toBe(koMessages.content.channelPostsCancelScheduledConfirmReversible);
    expect(what).not.toBe(reversible);
    expect(document.body.querySelectorAll('p p').length).toBe(0);

    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsCancelScheduledConfirmAction);
    expect(confirmButton).not.toBeUndefined();
    await act(async () => {
      confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(cancelCalled).toBe(true);
    expect(container.textContent).toContain(koMessages.content.channelPostsCancelScheduledSuccess);
    // 리로드 없이 로컬 갱신 — command_status가 더 이상 취소가능 값이 아니므로 버튼이 사라진다.
    expect(container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]')).toBeNull();
    // 페드루 PO 블로커 — 배너뿐 아니라 §17-10 "취소됨" 오버레이도 리로드 없이 선다.
    expect(container.querySelector('[data-testid="channel-post-cancelled-notice"]')?.textContent)
      .toBe(koMessages.content.channelPostsCancelledNotice);
  });

  // story #3426 ①-d — PUBLICATION_COMMAND_NOT_CANCELLABLE은 current_status를 실어
  // "이미 {status} 상태입니다"를 조립한다(labelKey 비움, TEXT_TOO_LONG과 같은 패턴).
  it('⭐예약 취소 실패(409 PUBLICATION_COMMAND_NOT_CANCELLABLE) — current_status가 보간된 조립 문구가 보이고 버튼은 그대로 남는다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'pending', reapproval_required: false, command_status: 'pending' },
      onCancelScheduled: () => ({ status: 409, body: { detail: { code: 'PUBLICATION_COMMAND_NOT_CANCELLABLE', message: '이미 실행 중입니다', current_status: 'in_progress' } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]') as HTMLButtonElement;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsCancelScheduledConfirmAction);
    await act(async () => {
      confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(container.textContent).toContain('이미 in_progress 상태라 취소할 수 없어요');
    expect(container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]')).not.toBeNull();
  });

  // story #3426 ①-c — 회수 클릭→ConfirmDialog→성공(리로드 없이 배너만, chip 갱신은 별도 설계 이슈로 명시 보류).
  it('⭐회수 — 확認 다이얼로그를 거쳐 성공하면 회수 완료 배너가 보인다', async () => {
    let unpublishCalled = false;
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      onUnpublish: () => { unpublishCalled = true; return { status: 200, body: { publication_id: 'pub-1', status: 'unpublished', external_id: 'media-1', unpublished_at: '2026-09-04T01:00:00Z' } }; },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    // 카디르 QA①·유나 §8 — 회수도 "무엇이 멈추나"·"되돌릴 수 있나" 별도 노드 확인.
    const what = document.body.querySelector('[data-testid="channel-post-unpublish-confirm-what"]');
    const reversible = document.body.querySelector('[data-testid="channel-post-unpublish-confirm-reversible"]');
    // story #3426 후속(페드루 지시·유나 435fd06d 실측, 2026-09-10) — 이 문구가
    // 채널 무관하게 「Threads」를 박아 놨었다. 이 스토리의 표본 draft가 channel:
    // 'threads'(70행)라 보간 결과가 우연히 옛 값과 같아 보이지만, 지금은 실제로
    // channelLabel('threads', t) 보간을 거친 값 — 템플릿 그대로가 아니다(아래
    // sandbox 표본 테스트가 그 차이를 실제로 가른다).
    expect(what?.textContent).toBe(
      koMessages.content.channelPostsUnpublishConfirmWhat.replace('{channel}', koMessages.channelConnect.channelThreads),
    );
    expect(reversible?.textContent).toBe(koMessages.content.channelPostsUnpublishConfirmReversible);
    expect(what).not.toBe(reversible);

    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsUnpublishConfirmAction);
    expect(confirmButton).not.toBeUndefined();
    await act(async () => {
      confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(unpublishCalled).toBe(true);
    expect(container.textContent).toContain(koMessages.content.channelPostsUnpublishSuccess);
    // 페드루 PO 정정(2026-09-04 08:40Z) — 회수 뒤 로컬 상태를 서버가 다음 로드에서 줄 값과
    // 같은 모양으로 맞춘다: publication_status='unpublished'·published_at=null·permalink=null.
    // 리로드 없이 「회수됨」 오버레이가 뜨고, 발행됨 정보 카드·회수 버튼은 사라진다.
    expect(container.querySelector('[data-testid="channel-post-unpublished-notice"]')?.textContent)
      .toBe(koMessages.content.channelPostsUnpublishedNotice.replace('{channel}', koMessages.channelConnect.channelThreads));
    expect(container.querySelector('[data-testid="channel-post-published-info"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-unpublish-button"]')).toBeNull();
  });

  // story #3426 후속(페드루 지시·유나 435fd06d 실측, 2026-09-10) — 회수 확認 다이얼로그
  // "무엇이 멈추나" 문구가 채널 무관하게 「Threads」를 박아 놨었다. sandbox 초안(헤더는
  // 이미 channelLabel(draft.channel, t)로 정확히 그린다, :1921)으로 렌더해 그 채널의
  // 라벨로 보간되는지 직접 잰다. 뮤테이션 대상: page.tsx의
  // `t('channelPostsUnpublishConfirmWhat', { channel: channelLabel(...) })`에서 두
  // 번째 인자(보간)를 걷으면 이 테스트가 RED가 되어야 한다(rendered text가 그대로
  // "{channel}에서…"로 나가 아래 toBe가 실패).
  it('⭐회수 확認 다이얼로그 — sandbox 초안은 「Threads」가 아니라 그 채널 라벨로 보간된다', async () => {
    stubFetch({
      draftDetail: {
        channel: 'sandbox', gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      } as never,
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    const what = document.body.querySelector('[data-testid="channel-post-unpublish-confirm-what"]');
    expect(what?.textContent).toBe(
      koMessages.content.channelPostsUnpublishConfirmWhat.replace('{channel}', koMessages.channelConnect.channelLabelSandbox),
    );
    expect(what?.textContent).not.toContain(koMessages.channelConnect.channelThreads);
  });

  // 페드루 PO nit(2026-09-04 09:07Z) — 이전 판 테스트명이 "서버 문구가 보인다"였지만
  // 실제로는 서버 원문이 아니라 §17-11 FE 정본 문구가 뜬다(role='owner' 분기) — 이름 정정.
  it('⭐회수 실패(422 CHANNEL_SCOPE_INSUFFICIENT) — 서버 원문 대신 §17-11 FE 정본 문구(owner 분기)가 보인다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      onUnpublish: () => ({ status: 422, body: { detail: { code: 'CHANNEL_SCOPE_INSUFFICIENT', message: '스코프가 부족합니다', required_scopes: ['threads_delete'] } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsUnpublishConfirmAction);
    await act(async () => {
      confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    // story #3426 ①-d(doc §17-11) — CHANNEL_SCOPE_INSUFFICIENT는 서버 원문이 아니라
    // §17-11 role 분기 정본 문구를 그대로 재사용한다(role='owner' 기본).
    // story #3458 — 이 결과 배너는 plain string(unpublishResult.text)이라 <link> 태그를
    // 벗겨서 쓴다(버튼 밖 사유줄만 t.rich로 실 링크).
    expect(container.textContent).toContain(koMessages.content.channelPostsUnpublishScopeInsufficientOwner.replace(/<\/?link>/g, ''));
  });

  // story #3426 ①-d(카디르 QA 계획 ⑤ 선례) — "api-error.ts가 파싱한다"는 사실만으로 화면
  // 렌더까지 됐다고 넘기지 않는다. 나머지 신규 코드도 개별 mock으로 실제 렌더 문구를 pin.
  it('⭐예약 취소 실패(404 PUBLICATION_COMMAND_NOT_FOUND) — 화면에 사람 말이 실제로 렌더된다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'pending', reapproval_required: false, command_status: 'pending' },
      onCancelScheduled: () => ({ status: 404, body: { detail: { code: 'PUBLICATION_COMMAND_NOT_FOUND' } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    const trigger = container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]') as HTMLButtonElement;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsCancelScheduledConfirmAction);
    await act(async () => {
      confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect(container.textContent).toContain(koMessages.content.errorPublicationCommandNotFound);
  });

  it.each([
    ['CHANNEL_POST_NOT_PUBLISHED', 409, 'errorChannelPostNotPublished'],
    ['CHANNEL_UNPUBLISH_UNSUPPORTED', 422, 'errorChannelUnpublishUnsupported'],
  ] as const)('⭐회수 실패(%s) — 화면에 사람 말이 실제로 렌더된다', async (code, status, key) => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      onUnpublish: () => ({ status, body: { detail: { code } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();
    const trigger = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsUnpublishConfirmAction);
    await act(async () => {
      confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect(container.textContent).toContain(koMessages.content[key]);
  });

  // story #3402 PR2 ②-b(T7) — 발행 버튼 클릭 배선.
  it('⭐발행 성공 — permalink/external_id/published_at이 draft에 병합돼 T7 발행됨 정보가 즉시 보인다(재로드 없이)', async () => {
    stubFetch({ draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    expect(container.textContent).toContain(koMessages.content.publishSuccess.replace('{time}', '').split('{')[0]);
    expect(container.querySelector('[data-testid="channel-post-published-info"]')).not.toBeNull();
    expect(container.querySelector('a[href="https://threads.net/@x/1"]')).not.toBeNull();
  });

  // story #4264(까디르 codex P1 · PO 17:33Z) — 게시는 됐는데 permalink 조회가 실패하면 BE는 게시 성공 · id 보존 ·
  // permalink만 비워 준다. 성공 문장이 나오고 발행됨 정보는 서되 깨진 링크(빈 href)는 없다. 뮤테이션: 성공 조건을 예전
  // `permalink && published_at`로 되돌리면 «발행 실패»로 RED.
  it('⭐발행 성공인데 permalink가 비었다 — 성공 문장 · 발행됨 정보 · URL 줄은 «가져오지 못했어요»(«발행 실패» 아님)', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 200, body: { permalink: null, external_id: 'media-1', published_at: '2026-09-04T00:00:00Z', version_id: 'v1', publication_id: 'pub-1' } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    const result = container.querySelector('[data-testid="channel-post-publish-result"]');
    expect(result?.textContent).toContain(koMessages.content.publishSuccess.replace('{time}', '').split('{')[0]);
    expect(result?.textContent).not.toContain(koMessages.content.publishFailed);
    expect(container.querySelector('[data-testid="channel-post-published-info"]')).not.toBeNull();
    // 유나 디자인 확정 — 줄은 남기고 값은 «가져오지 못했어요»(깨진 링크 · 빈 href 0).
    expect(container.querySelector('[data-testid="channel-post-published-url-unavailable"]')?.textContent)
      .toBe(koMessages.content.publishedInfoUrlUnavailable);
    expect([...container.querySelectorAll('a')].some((a) => !a.getAttribute('href'))).toBe(false);
    // PO 17:38Z — 이미 나간 글을 사람이 다시 올리지 못하게 발행 버튼은 막힌다(예전: «발행 실패» + 버튼 살아 있음 = 이중 게시 길).
    expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
  });

  // story #3539(PO 確定 2026-09-06) — IG처럼 IMAGE 컨테이너가 비동기인 채널은 즉시
  // 발행 요청도 응답 시점엔 안 끝나 있을 수 있다(processing:true, permalink 등
  // 전부 null — 이게 «정상»이다·실패가 아니다). 예전엔 이 응답이 permalink&&
  // published_at도 scheduled도 아니라서 그냥 else(실패)로 떨어졌다.
  it('⭐#3539 — publish 응답 processing:true — 「발행 실패」 문구 0·§17-15 awaiting_container 오버레이가 재로드 없이 즉시 선다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 200, body: { version_id: 'v1', scheduled: false, processing: true } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-publish-result"]')).toBeNull();
    expect(container.textContent).not.toContain(koMessages.content.publishFailed);
    // story #4336 — 즉시 발행은 이제 워커가 돌린다: processing 응답은 «발행하고 있어요»(유나) 한 줄.
    expect(container.querySelector('[data-testid="channel-post-publishing-notice"]')?.textContent).toBe(koMessages.content.channelPostsPublishingNotice);
  });

  it('⭐#4336 — «발행 중»이면 초안을 다시 읽어(5초) 워커가 끝낸 결과로 넘어간다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      stubFetch({
        draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
        onPublish: () => ({ status: 200, body: { version_id: 'v1', scheduled: false, processing: true } }),
        detailAfterPublishSequence: [
          { processing_kind: 'publishing', command_status: 'pending' },
          { processing_kind: null, command_status: 'completed', publication_status: 'published', published_at: '2026-09-26T00:00:00Z', external_id: 'media-1', permalink: 'https://threads.net/@x/1', publication_id: 'pub-1' },
        ],
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      await act(async () => { (container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).click(); });
      await flush();
      expect(container.querySelector('[data-testid="channel-post-publishing-notice"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')).toBeNull(); // #4336 AC4 — 알림 하나(배지 중복 0)
      // #4336 M11(까디르) — 정상 진행 줄엔 발행 취소 버튼이 없다(취소는 워커 예산 밖으로 멈춘 줄에만).
      expect(container.querySelector('[data-testid="channel-post-cancel-publish-button"]')).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await flush();
      expect(container.querySelector('[data-testid="channel-post-publishing-notice"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('⭐#4336 — 워커 예산 밖(WORKER_TICK_BUDGET_TOO_SMALL)이면 «발행 중» 대신 사유 줄(경고) + 발행 취소 · 발행 버튼 잠김', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        command_status: 'pending', command_reason_code: 'WORKER_TICK_BUDGET_TOO_SMALL', processing_kind: null,
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const notice = container.querySelector('[data-testid="channel-post-worker-budget-notice"]');
    expect(notice?.textContent).toContain(koMessages.content.channelPostsPublishStuckNotice);
    expect(notice?.className).toContain('warning');
    expect(container.querySelector('[data-testid="channel-post-publishing-notice"]')).toBeNull();
    expect(notice?.querySelector('[data-testid="channel-post-cancel-publish-button"]')?.textContent).toBe(koMessages.content.channelPostsCancelPublishCta);
    expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(true);
    // #4336 AC4 — 목록용 배지(같은 문장)는 여기서 또 그리지 않는다(알림 하나).
    expect(container.querySelector('[data-testid="channel-post-failure-badge"]')).toBeNull();
  });

  it.each([
    [200, 'success', 'channelPostsCancelPublishSuccess'],
    [409, 'too_late', 'channelPostsCancelPublishTooLate'],
  ] as const)('⭐#4336 — 발행 취소 %s → %s 줄(정보) · 경고 줄 대신', async (status, result, key) => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        command_status: 'pending', command_reason_code: 'WORKER_TICK_BUDGET_TOO_SMALL',
      },
      onCancelPublish: () => (status === 200
        ? { status, body: { command_id: 'cmd-1', status: 'cancelled', reason_code: 'CANCELLED_BY_HUMAN' } }
        : { status, body: { detail: { code: 'PUBLICATION_ALREADY_STARTED', current_status: 'in_progress' } } }),
      draftAfterCancelPublish: status === 200
        ? { command_status: 'cancelled', command_reason_code: 'CANCELLED_BY_HUMAN' }
        : { command_status: 'in_progress', command_reason_code: null, processing_kind: 'publishing' },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-cancel-publish-button"]') as HTMLButtonElement).click(); });
    await flush();
    const line = container.querySelector('[data-testid="channel-post-cancel-publish-result"]');
    expect(line?.getAttribute('data-result')).toBe(result);
    expect(line?.textContent).toBe(koMessages.content[key]);
    expect(container.querySelector('[data-testid="channel-post-worker-budget-notice"]')).toBeNull();
  });

  it('⭐#4336 — 발행 취소가 그 밖 실패면 경고 줄은 그대로 · «취소를 하지 못했어요» 한 줄 더', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        command_status: 'pending', command_reason_code: 'WORKER_TICK_BUDGET_TOO_SMALL',
      },
      onCancelPublish: () => ({ status: 500, body: { detail: 'boom' } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-cancel-publish-button"]') as HTMLButtonElement).click(); });
    await flush();
    const notice = container.querySelector('[data-testid="channel-post-worker-budget-notice"]');
    expect(notice).not.toBeNull();
    expect(notice?.querySelector('[data-testid="channel-post-cancel-publish-failed"]')?.textContent).toBe(koMessages.content.channelPostsCancelPublishFailed);
  });

  it('⭐#3539 — processing:true 뒤 발행 버튼이 비활성으로 바뀐다(오버레이 규칙대로·다시 눌러 CHANNEL_PUBLISH_IN_PROGRESS로 꼬이는 것 방지)', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 200, body: { version_id: 'v1', scheduled: false, processing: true } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();

    expect(btn.disabled).toBe(true);
  });

  // story #3402 PR2 ②-c(AC10) — CHANNEL_TEXT_TOO_LONG은 api-error.ts가 humanMessageKey를
  // 일부러 비워 두고 max_length/current_length만 실어 오는 코드다 — page.tsx가 doc §5
  // 표 그대로("500자 한도인데 517자예요") 값을 실제로 보간해 조립하는지 pin한다.
  it('⭐발행 실패(CHANNEL_TEXT_TOO_LONG) — max_length/current_length가 실제 값으로 보간된 문구가 보인다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 422, body: { detail: { code: 'CHANNEL_TEXT_TOO_LONG', message: '한도 초과', max_length: 500, current_length: 517 } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    expect(container.textContent).toContain('500자 한도인데 517자예요');
  });

  it('⭐발행 실패(CHANNEL_RATE_LIMITED) — reset_at이 실제 시각으로 보간된 문구가 보인다', async () => {
    const resetAt = '2026-09-05T00:00:00Z';
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 429, body: { detail: { code: 'CHANNEL_RATE_LIMITED', message: '한도 초과', reset_at: resetAt } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    // story 3436(묶음 5 확장, PO 지적) — §11-2 정본 형식(formatScheduledAt)으로 pin 이동
    // (toLocaleString()은 브라우저 로케일 의존이라 이 화면의 다른 시각 표기와도 어긋났다).
    expect(container.textContent).toContain(formatScheduledAt(resetAt, resolveDisplayTimezone().tz, Intl.DateTimeFormat().resolvedOptions().timeZone).display);
  });

  // story #3598(유나 §AC9 문구 確定 2026-09-06 15:44Z) — errorChannelPublishProviderError
  // 교체 2 — 「받지 못했습니다」(전달 실패 단정)를 「처리하지 못했습니다 — 자동 재시도
  // 중」으로(뒷문장은 AC6 승격 조건과 같은 판에 나가야 참이 되는 문구, 새 낱말 0).
  it('⭐#3598 — CHANNEL_PUBLISH_PROVIDER_ERROR 발행 실패는 새 문구(처리 실패·자동 재시도)를 렌더한다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 502, body: { detail: { code: 'CHANNEL_PUBLISH_PROVIDER_ERROR', message: 'raw' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();

    expect(container.textContent).toContain(
      '채널이 요청을 처리하지 못했어요 — 자동으로 다시 시도하고 있어요. 계속 실패하면 연결 상태에 표시돼요.',
    );
    expect(container.textContent).not.toContain('채널이 요청을 받지 못했습니다.');
  });

  // 카디르 QA 계획(2026-09-04) ⑤ — "api-error.ts가 파싱한다"는 사실만으로 화면 렌더까지
  // 됐다고 넘기지 않는다. AC10 12행 중 GATE_ALREADY_HELD·TEXT_TOO_LONG·RATE_LIMITED를
  // 뺀 나머지를 각 코드마다 개별 mock 응답으로 주입해 실제 렌더 문구를 pin한다.
  // ⚠️실측으로 찾은 결함(이 테스트를 쓰다가 발견) — 아래 6개 코드의 labelKey(api-error.ts)
  // 가 가리키는 번역 키 자체가 messages/*.json에 없었다(정의만 있고 값이 없어 next-intl이
  // MISSING_MESSAGE로 깨짐) — 이번에 추가해 해소.
  it.each([
    ['CHANNEL_TOKEN_EXPIRED', 409, koMessages.content.errorChannelTokenExpired],
    ['CHANNEL_CONNECTION_NOT_ACTIVE', 409, koMessages.content.errorChannelConnectionNotActive],
    ['CHANNEL_POST_APPROVER_ROLE_MISSING', 409, koMessages.content.errorChannelApproverRoleMissing],
    ['CHANNEL_PUBLISH_IN_PROGRESS', 409, koMessages.content.errorChannelPublishInProgress],
    ['CHANNEL_PUBLISH_PROVIDER_ERROR', 502, koMessages.content.errorChannelPublishProviderError],
    ['EXTERNAL_PUBLISH_APPROVAL_REQUIRED', 403, koMessages.content.errorApprovalRequired],
    ['SITE_POST_SEAL_MISSING', 409, koMessages.content.errorSealMissing],
    ['SITE_POST_REAPPROVAL_REQUIRED', 409, koMessages.content.errorReapprovalRequired],
  ])('⭐발행 실패(%s, AC10) — 화면에 해당 행의 사람 말이 실제로 렌더된다', async (code, status, expectedText) => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status, body: { detail: { code, message: 'raw' } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    expect(container.textContent).toContain(expectedText);
  });

  // story #3414(PR#3769, 리뷰중) 대조 — 페드루 PO 지적(2026-09-04 05:44Z): scheduled=true
  // 응답은 permalink/external_id/published_at 셋 다 null이 정상이다(즉시 경로가 아니라
  // command만 만들고 워커가 나중에 실행). 그 null을 "발행됨"으로 그리면 AC2 규율(모르는
  // 것을 아는 것처럼 안 보여준다) 위반이라 scheduled 분기가 permalink 분기보다 먼저 와야
  // 한다 — 이 테스트가 그 순서를 pin한다.
  it('⭐발행 성공(예약, story #3414) — scheduled=true면 published_at이 null이어도 T7이 아니라 예약 안내가 보인다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({
        status: 200,
        body: { permalink: null, external_id: null, published_at: null, version_id: 'v1', scheduled: true, command_id: 'cmd-1', scheduled_at: '2026-09-05T00:00:00Z' },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-published-info"]')).toBeNull();
    const result = container.querySelector('[data-testid="channel-post-publish-result"]');
    // story 3436(묶음 5 확장) — §11-2 정본 형식으로 pin 이동(회귀 아님).
    expect(result?.textContent).toContain(formatScheduledAt('2026-09-05T00:00:00Z', resolveDisplayTimezone().tz, Intl.DateTimeFormat().resolvedOptions().timeZone).display);
  });

  // 디디군 리뷰 nit(2026-09-04 06:05Z, PR#3769 진행 중 발견) — 재발행 요청이 이번엔
  // scheduled=true로 응답(permalink/external_id/published_at 셋 다 null)해도, 이미 예전에
  // 발행돼 draft에 남아있던 published_at·permalink를 지우면 안 된다. handlePublish의
  // scheduled 분기가 permalink 존재 분기보다 먼저라 setDraft 병합 자체를 안 타는 것으로
  // 이미 해소돼 있음 — 이 테스트가 그 사실을 pin한다.
  it('⭐scheduled=true 응답이 기존 발행됨 정보(published_at 등)를 지우지 않는다(디디군 리뷰 대조)', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://old-permalink', published_at: '2026-09-01T00:00:00Z', external_id: 'old-id',
        publication_id: 'pub-old',
      },
      onPublish: () => ({
        status: 200,
        body: { permalink: null, external_id: null, published_at: null, version_id: 'v2', scheduled: true, command_id: 'cmd-1', scheduled_at: '2026-09-05T00:00:00Z' },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    const info = container.querySelector('[data-testid="channel-post-published-info"]');
    expect(info?.textContent).toContain('old-permalink');
    expect(container.querySelector('a[href="https://old-permalink"]')).not.toBeNull();
  });

  // story #3402 AC11(doc §5-1) — "왜 막혔나"(reason)와 "밖으로 나갔나"(externalImpact)는
  // 서로 다른 텍스트 노드로 각각 존재해야 한다(카디르 QA 계획 ④ — 겹치는 단어로 한 문장에
  // 뭉쳐 정규식 하나로 통과하는 함정 방지).
  it('⭐AC11 — 4xx로 막힌 실패(예: CONNECTION_NOT_ACTIVE)는 "Threads에 아무것도 보내지 않았다"가 별도 노드로 보인다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 409, body: { detail: { code: 'CHANNEL_CONNECTION_NOT_ACTIVE' } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    const reason = container.querySelector('[data-testid="channel-post-publish-error-reason"]');
    const impact = container.querySelector('[data-testid="channel-post-publish-external-impact"]');
    expect(reason?.textContent).toBe(koMessages.content.errorChannelConnectionNotActive);
    expect(impact?.textContent).toBe(koMessages.content.channelPostsExternalImpactNotSent);
    // 두 문장이 진짜 별개 DOM 노드인지(하나로 뭉쳐 겹치는 키워드만 있는 게 아닌지) 확인.
    expect(reason).not.toBe(impact);
    // 카디르 QA 실결함(2026-09-04) — 이 블록의 부모가 AlertDescription(=<p>)이다. <p> 안에
    // <p>를 또 두면 HTML 무효+Next hydration 에러가 실제로 났다(jsdom 테스트는 관대해서
    // DOM은 만들어 주지만 실브라우저/hydration은 안 봐준다) — 구조 자체를 assert한다.
    expect(container.querySelectorAll('p p').length).toBe(0);
    expect(reason?.tagName).not.toBe('P');
    expect(impact?.tagName).not.toBe('P');
  });

  it('⭐AC11 — 502(PROVIDER_ERROR)는 "요청은 나갔다" 별도 안내가 보인다(4xx와 다른 문구)', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 502, body: { detail: { code: 'CHANNEL_PUBLISH_PROVIDER_ERROR' } } }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-publish-external-impact"]')?.textContent)
      .toBe(koMessages.content.channelPostsExternalImpactReachedProvider);
  });

  it('canPublish=false면 발행 버튼을 눌러도 아무 일도 안 일어난다(handlePublish 가드)', async () => {
    stubFetch({ draftDetail: { gate_status: null } });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-published-info"]')).toBeNull();
  });

  it('⭐story 5048 ⑤ — 불러오기 실패(500)의 「다시 시도」는 다시 읽는다(요청이 늘어난다) · 404 · 403엔 없다', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const retry = [...container.querySelectorAll('[data-slot="ds-error-state"] button')].find((b) => b.textContent === koMessages.common.retry) as HTMLButtonElement;
    expect(retry).toBeDefined();
    const before = fetchMock.mock.calls.length;
    await act(async () => { retry.click(); });
    await flush();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    for (const status of [404, 403]) {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status, json: async () => ({}) })));
      await act(async () => { root.render(wrap(<ChannelPostEditPage key={status} />)); });
      await flush();
      const box = container.querySelector('[data-slot="ds-error-state"]');
      expect(box, String(status)).not.toBeNull();
      expect([...box!.querySelectorAll('button')].some((b) => b.textContent === koMessages.common.retry), String(status)).toBe(false);
    }
  });

  it('로드 실패(500) — 오류 알림을 보인다 · 나가는 링크는 0(막다른 길 아닌 다시 시도 부류)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.textContent).toContain(koMessages.content.editLoadFailed);
    expect(container.querySelector('[data-slot="ds-error-state"]')).not.toBeNull(); // story 5048 ⑤: the ds ErrorState
    // story #3667(3662 후속) — 그 외 실패(3644/3632 봉투)엔 목록 링크를 안 그린다.
    expect(container.querySelector('a[href="/content/channel-posts"]')).toBeNull();
  });

  // story #3662(campaigns/[campaignId]/page.tsx:76 선례, 유나 確定) — 404/403/네트워크
  // 예외까지 4표본으로 문장이 갈리는지 고정(500은 위 표본이 이미 editLoadFailed로 커버).
  it('로드 실패(404) — 「찾을 수 없습니다」+목록으로 나가는 링크', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.textContent).toContain(koMessages.content.editNotFound);
    expect(container.textContent).not.toContain(koMessages.content.editLoadFailed);
    // story #3667 — 유나 #4016 적기만 ②(막다른 길) 처방: 목록으로 나가는 링크 1개.
    const backLink = container.querySelector('a[href="/content/channel-posts"]');
    expect(backLink).not.toBeNull();
    expect(backLink?.textContent).toBe(koMessages.content.channelPostsCalendarBackToListCta);
  });

  // story #3673(유나 #4016 적기만 ① — content/[draftId]와 같은 a11y 층) — role=alert
  // aria-live=assertive aria-atomic=true 셋 다 이 화면 오류 Alert에도 있어야 한다.
  // Alert 컴포넌트 기본 유도값이므로 화면이 문자열로 재선언하지 않아도 된다(AC2).
  it('로드 실패(404) — 오류 Alert가 role=alert·aria-live=assertive·aria-atomic=true를 갖는다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const alertEl = container.querySelector('[role="alert"]');
    expect(alertEl).not.toBeNull();
    expect(alertEl?.getAttribute('aria-live')).toBe('assertive');
    expect(alertEl?.getAttribute('aria-atomic')).toBe('true');
    expect(alertEl?.getAttribute('data-slot')).toBe('ds-error-state'); // story 5048 ⑤: the whole-page «cannot show this» is the ds ErrorState (was the ui destructive Alert)
  });

  it('로드 실패(403) — 「볼 권한이 없습니다」+목록으로 나가는 링크', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })));
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.textContent).toContain(koMessages.content.editForbidden);
    expect(container.querySelector('[data-slot="ds-error-state"]')).not.toBeNull(); // story 5048 ⑤: the ds ErrorState
    expect(container.textContent).not.toContain(koMessages.content.editLoadFailed);
    const backLink = container.querySelector('a[href="/content/channel-posts"]');
    expect(backLink).not.toBeNull();
    expect(backLink?.textContent).toBe(koMessages.content.channelPostsCalendarBackToListCta);
  });

  it('로드 실패(네트워크 예외) — 기존 editLoadFailed로 남는다 · 나가는 링크는 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.textContent).toContain(koMessages.content.editLoadFailed);
    expect(container.querySelector('[data-slot="ds-error-state"]')).not.toBeNull(); // story 5048 ⑤: the ds ErrorState
    expect(container.textContent).not.toContain(koMessages.content.editNotFound);
    expect(container.textContent).not.toContain(koMessages.content.editForbidden);
    expect(container.querySelector('a[href="/content/channel-posts"]')).toBeNull();
  });

  // 페드루 PO 권고(#4022 리뷰, 2026-09-07) — 유나 #4016 적기만 ③(엇갈린 status
  // 조합 미측). 주 데이터(draftRes)는 200인데 보조(versionsRes)만 404/403이면
  // 「서버 불변식 위반에 가까워 그 외/loadError로 접는다」(코드 주석 그대로)가
  // 실제로도 그렇게 동작함을 못 박는다 — draftRes.status만 본다는 의도의 고정.
  it('엇갈린 status(주 데이터 200 + 보조 404) — notFound가 아니라 editLoadFailed로 접힌다', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes(`/channel-posts/drafts/${DRAFT_ID}/versions`)) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      if (url.includes(`/channel-posts/drafts/${DRAFT_ID}`)) {
        return { ok: true, status: 200, json: async () => ({ data: DRAFT_DETAIL }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.textContent).toContain(koMessages.content.editLoadFailed);
    expect(container.querySelector('[data-slot="ds-error-state"]')).not.toBeNull(); // story 5048 ⑤: the ds ErrorState
    expect(container.textContent).not.toContain(koMessages.content.editNotFound);
    expect(container.textContent).not.toContain(koMessages.content.editForbidden);
    expect(container.querySelector('a[href="/content/channel-posts"]')).toBeNull();
  });


  // story f30da19a AC5 — T3(상세 머리).
  it('⭐AC5 — channel=sandbox면 상세 머리에 「테스트」 배지가 뜬다', async () => {
    stubFetch({ draftDetail: { channel: 'sandbox' } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-sandbox-test-badge"]')?.textContent)
      .toBe(koMessages.content.channelPostsSandboxTestBadge);
  });

  it('AC5 — channel=threads(실채널)면 배지가 없다', async () => {
    stubFetch({});
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-sandbox-test-badge"]')).toBeNull();
  });

  // B3(페드루 PO, 2026-09-04 13:14Z) — FailureActionBadge가 정의만 있고 이 화면엔
  // mount 안 돼 있던 갭(#3422 AC3). 표본 5종이 상세에서 실제로 「보인다」를 pin한다.
  describe('⭐B3 — 실패 배지 5종이 상세에서 보인다', () => {
    it('blocked', async () => {
      // story #4290(까디르 QA ①) — 서버가 사람 재시도를 받는 blocked(연결을 고친 뒤)면 «다시 시도»도 — 예전엔 command_retryable=true인데 버튼이 없었다.
      stubFetch({ draftDetail: { command_status: 'blocked', failure_kind: 'connection' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const badge = container.querySelector('[data-testid="channel-post-failure-badge"]');
      expect(badge?.textContent).toContain(koMessages.content.channelPostsFailureBlocked);
      // story #4304 — 연결 사유면 머리 줄에 «연결 확인»(연결 화면) — 버튼보다 앞.
      const link = badge?.querySelector('[data-testid="channel-post-failure-connection-link"]');
      expect(link?.getAttribute('href')).toBe('/organization/channels');
      const retry = badge?.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement | null;
      expect(retry?.textContent).toBe(koMessages.content.channelPostsFailureRetryCta);
      expect(retry?.disabled).toBe(false);
    });

    it('blocked — 조직 «외부 발행 일시 중지»로 멈춤(재시도 불가): 일시 중지 문장 · 버튼 0 · 연결 문구 0(story #4305)', async () => {
      stubFetch({ draftDetail: { command_status: 'blocked', failure_kind: 'paused', command_retryable: false } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')?.textContent)
        .toBe(`${koMessages.content.channelPostsFailurePaused} — ${koMessages.content.channelPostsFailurePausedResumes}`);
      // 발행 사유줄도 연결이 아니라 일시 중지 문장(연결 화면 링크 0).
      const reason = container.querySelector('[data-testid="channel-post-command-inflight-reason"]');
      expect(reason?.textContent).toBe(koMessages.content.errorExternalPublishPaused);
      expect(reason?.querySelector('a')).toBeNull();
      expect(container.textContent).not.toContain(koMessages.content.channelPostsFailureBlocked);
      expect(container.querySelector('[data-testid="channel-post-failure-retry-button"]')).toBeNull();
      // story #4304 — 일시정지는 연결 사유가 아니라 «연결 확인»도 없다.
      expect(container.querySelector('[data-testid="channel-post-failure-connection-link"]')).toBeNull();
    });

    it('needs_check', async () => {
      stubFetch({ draftDetail: { command_status: 'pending', failure_kind: 'needs_check' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="channel-post-failure-retry-button"]')?.textContent)
        .toBe(koMessages.content.channelPostsFailureCheckedRetryCta);
    });

    it('auto_retry', async () => {
      stubFetch({
        draftDetail: { command_status: 'pending', failure_kind: 'transient', next_retry_at: '2026-09-05T00:00:00Z' },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="channel-post-failure-retry-button"]')).toBeNull();
    });

    it('dead_letter', async () => {
      stubFetch({ draftDetail: { command_status: 'dead_letter' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="channel-post-failure-retry-button"]')?.textContent)
        .toBe(koMessages.content.channelPostsFailureRetryCta);
    });

    it('voided', async () => {
      stubFetch({ draftDetail: { command_status: 'voided', command_reason_code: 'CONTENT_CHANGED' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')?.textContent)
        .toBe(koMessages.content.channelPostsFailureVoidedWithReason.replace('{reason}', '본문이 바뀜'));
    });
  });

  // story f061c1a3(#3422 AC3 잔여) — 실패 배지 「재시도」 클릭 배선. ConfirmDialog는
  // Portal이라 document.body에 뜬다(cancel-scheduled·unpublish 다이얼로그 테스트와 동형).
  describe('⭐f061c1a3 — 재시도 클릭 배선(dead_letter 확認 다이얼로그·needs_check 2단계)', () => {
    it('⭐AC1 — dead_letter 재시도 버튼 클릭 → 다이얼로그 열림(무엇이·되돌릴 수 있나) → 취소는 호출 0', async () => {
      let retryCalled = 0;
      stubFetch({ draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' }, onRetry: () => { retryCalled++; return { status: 200 }; } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      expect(retryBtn.disabled).toBe(false);
      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();

      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-what"]')?.textContent)
        .toBe(koMessages.content.channelPostsRetryConfirmWhatDeadLetter);
      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-reversible"]')?.textContent)
        .toBe(koMessages.content.channelPostsRetryConfirmReversible);
      // story #3402 갭(2026-09-10) 회귀 — failure_kind가 needs_check가 아닌 dead_letter
      // (여기는 기본값 null=transient류)는 체크리스트가 없다. needs_check인 dead_letter는
      // 아래 별도 테스트("dead_letter ∧ needs_check").
      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-checklist"]')).toBeNull();

      // story #3641 — cancelBtn이 undefined면 dispatchEvent가 옵셔널 체이닝으로 조용히
      // no-op해 아래 retryCalled===0 단언이 "취소를 클릭 안 한 것"만으로도 거짓 통과한다
      // (키 삭제·라벨 변경이 이 자리를 못 잡는 함정, story 본문이 명시 경고). 버튼을 실제로
      // 찾았는지부터 먼저 확認한다.
      const cancelBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.common.cancel);
      expect(cancelBtn).toBeDefined();
      await act(async () => { cancelBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      expect(retryCalled).toBe(0);
    });

    it('⭐AC1 — dead_letter 확認 시 BFF POST(commandId 그대로) 1회 → 성공 뒤 서버 상태로 배지 갱신(재조회)', async () => {
      let retryCalled = 0;
      stubFetch({
        draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' },
        onRetry: (commandId) => { retryCalled++; expect(commandId).toBe('cmd-1'); return { status: 200, body: { id: 'cmd-1', status: 'pending' } }; },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      const confirmBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.content.channelPostsRetryConfirmAction);
      await act(async () => { confirmBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();

      expect(retryCalled).toBe(1);
      expect(container.querySelector('[data-testid="channel-post-retry-result"]')?.textContent).toBe(koMessages.content.channelPostsRetrySuccess);
      // 서버가 pending으로 돌렸고 failure_kind는 null(백엔드 retry_dead_letter_command가
      // 지운다) — deriveFailureAction이 undefined를 내 배지 자체가 사라진다.
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')).toBeNull();
    });

    it('story #3449(유나 실측·페드루 정정 2026-09-10) — 재시도 성공 문구가 반복을 약속하지 않는다(1회뿐, 실패하면 다시 멈춘다)', async () => {
      // 실제로는 다음 tick 한 번만 더 시도하고(attempt_count 보존) 실패하면 곧바로
      // dead_letter로 되돌아간다(서비스 :227) — "자동 재시도 대기열"이라는 옛 문구는
      // 반복 재시도를 약속하는 것으로 읽혀 이 실동작과 어긋났다. 새 문구는 "한 번 더
      // 시도하고, 그래도 실패하면 다시 멈춘다"는 뜻을 정확히 담아야 한다.
      expect(koMessages.content.channelPostsRetrySuccess).not.toContain('대기열');
      expect(koMessages.content.channelPostsRetrySuccess).toContain('한 번 더');
      expect(koMessages.content.channelPostsRetrySuccess).toContain('그래도 실패하면');
    });

    it('AC1 — 403(HUMAN_ONLY)은 서버 원문 대신 로케일 문장(기존 매핑 · story #4266)', async () => {
      stubFetch({
        draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' },
        onRetry: () => ({ status: 403, body: { detail: { code: 'CHANNEL_POST_PUBLISH_HUMAN_ONLY', message: '채널 포스트 발행은 휴먼 멤버만 가능합니다(에이전트는 초안·상신까지).' } } }),
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      const confirmBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.content.channelPostsRetryConfirmAction);
      await act(async () => { confirmBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();

      // story #3454 — raw 토글이 이제 같은 Alert 안에 형제로 붙어 textContent가 늘었다
      // (AlertDescription 자체를 짚어 사람 문장만 본다, 토글 텍스트와 안 섞는다).
      expect(container.querySelector('[data-testid="channel-post-retry-result"] p')?.textContent)
        .toBe(koMessages.content.errorChannelPublishHumanOnly);
    });

    // story #4266 — 재시도 실패면 확인 창을 닫고 결과 줄(예전엔 창이 열린 채 · 오류 줄이 오버레이 뒤). 404는 다시 읽고 유나 문장.
    async function openAndConfirmRetry() {
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-what"]')).not.toBeNull();
      const confirmBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.content.channelPostsRetryConfirmAction);
      expect(confirmBtn).toBeDefined();
      await act(async () => { confirmBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
    }
    const draftGets = () => (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .filter(([u, init]) => String(u) === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}` && !(init as RequestInit | undefined)?.method).length;

    it('⭐#4266 AC1 — 재시도 500 → 확인 창이 닫히고 결과 줄이 보인다 · 서버 원문 0(로케일 문장)', async () => {
      stubFetch({
        draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' },
        onRetry: () => ({ status: 500, body: { detail: '내부 서버 원문 문장' } }),
      });
      await openAndConfirmRetry();
      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-what"]')).toBeNull();
      const line = container.querySelector('[data-testid="channel-post-retry-result"] p');
      expect(line?.textContent).toBe(koMessages.content.channelPostsRetryFailed);
      expect(line?.textContent).not.toContain('내부 서버 원문');
    });

    it('⭐#4266 AC2 — 재시도 404 → 창 닫힘 · 상태를 다시 읽고 유나 문장 · 서버 원문 0', async () => {
      stubFetch({
        draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' },
        onRetry: () => ({ status: 404, body: { detail: 'command를 찾을 수 없거나 재시도 대상이 아닙니다' } }),
        // 그 사이 다른 시도가 명령을 pending으로 돌렸다(서버: 지금 재시도 불가).
        draftAfterRejectedRetry: { command_status: 'pending', failure_kind: null },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const before = draftGets();
      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      const confirmBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.content.channelPostsRetryConfirmAction);
      await act(async () => { confirmBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-what"]')).toBeNull();
      expect(container.querySelector('[data-testid="channel-post-retry-result"] p')?.textContent)
        .toBe(koMessages.content.publicationRetryNotRetryableReloaded);
      expect(document.body.textContent).not.toContain('command를 찾을 수 없거나');
      expect(draftGets()).toBe(before + 1); // 상태를 다시 읽었다
    });

    // story #4290 — 낡은 화면: 다른 시도가 먼저 받아 내 재시도는 404인데, 그 사이 워커가 또 멈춰 같은 명령이 새 dead_letter(서버
    // command_retryable=true). 결과 줄은 «그 사이 다시 시도됐고…» · 버튼은 켜진 채(같은 사실). 뮤테이션: withReload가 다시 읽은 판정을
    // 무시하면 «지금은 다시 시도할 수 없는 상태예요»로 RED.
    it('⭐#4290 AC3 — 404 + 다시 읽은 글이 새 멈춤 → «그 사이 다시 시도됐고…» · 버튼 켜짐', async () => {
      stubFetch({
        draftDetail: { command_status: 'dead_letter', failure_kind: 'needs_check', command_id: 'cmd-1' },
        onRetry: () => ({ status: 404, body: { detail: 'x' } }),
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      const checklist = document.body.querySelector('[data-testid="channel-post-retry-confirm-checklist"]') as HTMLInputElement;
      await act(async () => { checklist.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      const confirmBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.content.channelPostsRetryConfirmAction);
      await act(async () => { confirmBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      expect(container.querySelector('[data-testid="channel-post-retry-result"] p')?.textContent)
        .toBe(koMessages.content.publicationRetryStoppedAgainReloaded);
      expect((container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement).disabled).toBe(false);
    });

    // story #4290 AC2 — 버튼은 서버 판정(command_retryable)만 본다. 화면이 상태로 따로 가르던 틈(pending + needs_check → 버튼 켜짐 · 서버
    // 404)과, 서버가 거짓이라고 한 dead_letter 모두 버튼 없음. 뮤테이션: 배지에 늘 onRetryClick을 넘기면 두 줄 다 RED.
    it.each([
      ['pending ∧ needs_check(예전 화면 판정 틈)', { command_status: 'pending', failure_kind: 'needs_check', command_id: 'cmd-9' }],
      ['dead_letter인데 서버 판정 false', { command_status: 'dead_letter', failure_kind: 'needs_check', command_id: 'cmd-9', command_retryable: false }],
    ])('⭐#4290 AC2 — %s → 다시 시도 버튼이 눌리지 않는다', async (_label, detail) => {
      stubFetch({ draftDetail: detail as Record<string, unknown> });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const btn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement | null;
      expect(btn === null || btn.disabled).toBe(true);
    });

    // 까디르 codex 4634 P2① — 재시도 뒤 다시 읽기가 실패하면 «다시 불러왔어요»라고 말하지 않고 이전 상태(배지)를 그대로 둔다.
    function failDraftReloadAfterRetry() {
      const base = globalThis.fetch as unknown as (u: RequestInfo | URL, i?: RequestInit) => Promise<unknown>;
      let retried = false;
      vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
        if (String(u).endsWith('/retry') && i?.method === 'POST') { retried = true; return base(u, i); }
        if (retried && String(u) === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}` && !i?.method) {
          return { ok: false, status: 500, json: async () => ({ detail: 'x' }) };
        }
        return base(u, i);
      }));
    }

    it('⭐#4634 P2① — 404 + 다시 읽기 실패 → «지금은 다시 시도할 수 없는 상태예요.» + «최신 상태는 불러오지 못했어요 …» · «다시 불러왔어요» 0 · 배지 그대로', async () => {
      stubFetch({
        draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' },
        onRetry: () => ({ status: 404, body: { detail: 'command를 찾을 수 없거나 재시도 대상이 아닙니다' } }),
      });
      failDraftReloadAfterRetry();
      await openAndConfirmRetry();
      const texts = [...container.querySelectorAll('[data-testid="channel-post-retry-result"] p')].map((e) => e.textContent);
      expect(texts).toEqual([koMessages.content.publicationRetryNotRetryable, koMessages.content.publicationRetryReloadFailed]);
      expect(container.textContent).not.toContain(koMessages.content.publicationRetryNotRetryableReloaded);
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')).not.toBeNull(); // 이전 상태 유지
    });

    it('#4634 P2① — 성공 + 다시 읽기 실패 → 성공 문장 뒤 «최신 상태는 불러오지 못했어요 …» · 배지 그대로(낡은 표시임을 말함)', async () => {
      stubFetch({ draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' } });
      failDraftReloadAfterRetry();
      await openAndConfirmRetry();
      const texts = [...container.querySelectorAll('[data-testid="channel-post-retry-result"] p')].map((e) => e.textContent);
      expect(texts).toEqual([koMessages.content.channelPostsRetrySuccess, koMessages.content.publicationRetryReloadFailed]);
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')).not.toBeNull();
    });

    it('#4266 — 네트워크 실패 → 창 닫힘 · «다시 시도하지 못했어요.»', async () => {
      stubFetch({ draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' } });
      const base = globalThis.fetch as unknown as (u: RequestInfo | URL, i?: RequestInit) => Promise<unknown>;
      vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
        if (String(u).endsWith('/retry') && i?.method === 'POST') throw new TypeError('network');
        return base(u, i);
      }));
      await openAndConfirmRetry();
      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-what"]')).toBeNull();
      expect(container.querySelector('[data-testid="channel-post-retry-result"] p')?.textContent).toBe(koMessages.content.channelPostsRetryFailed);
    });

    // AC2 — needs_check 2단계: 체크 前 확認 버튼 비활성, 체크 後 활성.
    it('⭐AC2 — needs_check는 체크리스트가 뜨고, 체크 前엔 다이얼로그 확認 버튼이 비활성이다', async () => {
      stubFetch({ draftDetail: { command_status: 'dead_letter', failure_kind: 'needs_check', command_id: 'cmd-2' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();

      const checklist = document.body.querySelector('[data-testid="channel-post-retry-confirm-checklist"]') as HTMLInputElement;
      expect(checklist).not.toBeNull();
      const confirmBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.content.channelPostsRetryConfirmAction) as HTMLButtonElement;
      expect(confirmBtn.disabled).toBe(true);

      await act(async () => { checklist.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      expect(confirmBtn.disabled).toBe(false);
    });

    it('AC2 — needs_check 확認 문구는 dead_letter와 다르다', async () => {
      stubFetch({ draftDetail: { command_status: 'dead_letter', failure_kind: 'needs_check', command_id: 'cmd-2' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();
      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-what"]')?.textContent)
        .toBe(koMessages.content.channelPostsRetryConfirmWhatNeedsCheck);
    });

    // story #3402 갭(유나 실측·PO 채택 ㉡, 2026-09-10) — BE가 needs_check를 즉시
    // dead_letter로 접어(publication_command.py:695-698) 위 「pending ∧ needs_check」
    // 조합은 라이브에서 사실상 도달 불가였다. 실제로 오는 형은 이 「dead_letter ∧
    // failure_kind=needs_check」다 — 이 조합에서도 같은 2단계 관문(배지 문면·CTA
    // 라벨·체크리스트·다이얼로그 "무엇이" 전부 needs_check 것)이 서야 한다. 뮤테이션
    // 대상: page.tsx의 isNeedsCheckGate에서 dead_letter+needsRecheck 절을 걷으면
    // (또는 failure-action.ts의 needsRecheck 계산을 걷으면) 이 테스트가 RED여야 한다.
    it('⭐AC2-b(3402 갭) — dead_letter ∧ failure_kind=needs_check도 needs_check 2단계 관문이 선다', async () => {
      stubFetch({ draftDetail: { command_status: 'dead_letter', failure_kind: 'needs_check', command_id: 'cmd-3' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      // 배지 문면·CTA 라벨부터 needs_check 것.
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')?.textContent)
        .toContain(koMessages.content.channelPostsFailureNeedsCheck);
      const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
      expect(retryBtn.textContent).toBe(koMessages.content.channelPostsFailureCheckedRetryCta);
      expect(retryBtn.disabled).toBe(false);

      await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      await flush();

      expect(document.body.querySelector('[data-testid="channel-post-retry-confirm-what"]')?.textContent)
        .toBe(koMessages.content.channelPostsRetryConfirmWhatNeedsCheck);
      const checklist = document.body.querySelector('[data-testid="channel-post-retry-confirm-checklist"]') as HTMLInputElement;
      expect(checklist).not.toBeNull();
      const confirmBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.content.channelPostsRetryConfirmAction) as HTMLButtonElement;
      expect(confirmBtn.disabled).toBe(true);

      await act(async () => { checklist.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
      expect(confirmBtn.disabled).toBe(false);
    });
  });

  // B4(페드루 PO, 2026-09-04 13:26Z) — command_status가 pending/blocked면 새 발행·예약
  // 상신을 막는다(이미 진행 중이거나 고쳐야 할 게 따로 있음). dead_letter는 예외
  // (f061c1a3 前까지 발행이 유일한 수동 재시도 경로) — 아래에서 활성 그대로임을 pin한다.
  describe('⭐B4 — command_status가 pending/blocked면 발행·예약 상신을 막는다(dead_letter는 예외)', () => {
    // story #78ecd9e5(2026-09-20, [절대일시리터럴=자정RED] 클래스) — 아래 두 테스트
    // (미래/과거 대칭 쌍)가 예전엔 '2026-09-20T00:00:00Z'를 "항상 미래"로 하드코드
    // 했는데, 실제 벽시계가 그 시각을 지나는 순간(오늘 UTC 자정) "과거"로 뒤집혀
    // develop CI가 영구 red가 됐다(use-reset-passed.ts의 `Date.now()` 비교가 실제
    // 시계를 쓰므로). `Date.now()`를 고정 시각으로 스텁해 벽시계와 완전히 무관하게
    // 만들고, 두 리터럴도 그 고정 시각 기준 상대 계산(±1일)으로 바꿔 대칭을 유지한다
    // — "더 먼 미래 리터럴"은 그 미래가 지나면 또 재발하는 시한폭탄이라 채택 안 함.
    const FIXED_NOW = new Date('2026-06-01T00:00:00Z').getTime();
    const RELATIVE_FUTURE = new Date(FIXED_NOW + 24 * 60 * 60 * 1000).toISOString();
    const RELATIVE_PAST = new Date(FIXED_NOW - 24 * 60 * 60 * 1000).toISOString();
    let dateNowSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      dateNowSpy = vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    });

    afterEach(() => {
      dateNowSpy.mockRestore();
    });

    // story #3808(배포 81 라이브 회차 실 결함, 페드루 PO 정정 決定 — 「누가 정한
    // 시각인가」 축) — pending 하나로는 예약(사람이 정한 시각)인지 backoff(시스템이
    // 정한 시각)인지 구별이 안 된다. scheduled_at 유무로 갈라 각각 pin한다.
    it('pending(backoff, scheduled_at 없음) — AC3 계약대로 발행·예약 상신을 잠그지 않는다(#3808)', async () => {
      stubFetch({
        draftDetail: {
          gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
          command_status: 'pending', scheduled_at: null,
        },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(false);
      expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
      expect(container.querySelector('[data-testid="channel-post-command-inflight-reason"]')).toBeNull();
      expect(container.querySelector('[data-testid="channel-post-schedule-submit-command-inflight-reason"]')).toBeNull();
    });

    it('pending(예약, scheduled_at 있음) — 발행·예약 상신 버튼이 비활성화되고 예약 전용 사유가 버튼 밖에 보인다(#3808)', async () => {
      stubFetch({
        draftDetail: {
          gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
          command_status: 'pending', scheduled_at: RELATIVE_FUTURE,
        },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(true);
      expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
      expect(container.querySelector('[data-testid="channel-post-command-inflight-reason"]')?.textContent)
        .toBe(koMessages.content.channelPostsCommandInFlightReasonScheduled);
      expect(container.querySelector('[data-testid="channel-post-schedule-submit-command-inflight-reason"]')?.textContent)
        .toBe(koMessages.content.channelPostsCommandInFlightReasonScheduled);
    });

    // story #3808 CHANGES 2(페드루 PO 지적 2026-09-12 19:05Z) — scheduled_at
    // 존재만 보면 예약 시각이 «지난 뒤»(워커가 이미 시도해 백오프로 넘어간 뒤,
    // BE 200 허용)에도 FE가 계속 잠그는 재발 클래스. scheduled_at이 과거면
    // (워커가 언젠가 시도했다가 실패해 백오프로 남은 흉내) 더 이상 잠그지 않는다.
    it('pending(scheduled_at이 과거) — 예약 시각이 지났으면 잠그지 않는다(#3808 CHANGES 2)', async () => {
      stubFetch({
        draftDetail: {
          gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
          command_status: 'pending', scheduled_at: RELATIVE_PAST,
        },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(false);
      expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
      expect(container.querySelector('[data-testid="channel-post-command-inflight-reason"]')).toBeNull();
      expect(container.querySelector('[data-testid="channel-post-schedule-submit-command-inflight-reason"]')).toBeNull();
    });

    // 유나 재판정(2026-09-04 13:37Z) — pending·blocked를 한 문장에 묶으면 절반은 틀린
    // 지시가 된다. blocked 전용 문구("연결 문제")가 예약 전용 문구("예약이 서버에...")와
    // 다른 것을 pin한다.
    it('blocked + 사유 모름 — 발행 영역 줄은 빼지 않고 중립 문장(연결 · 일시 중지 문장 0 · 링크 0 · story #4305)', async () => {
      stubFetch({ draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1', command_status: 'blocked', failure_kind: null } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const reason = container.querySelector('[data-testid="channel-post-command-inflight-reason"]');
      expect(reason?.textContent).toBe(koMessages.content.channelPostsCommandInFlightReasonBlockedUnknown);
      expect(reason?.querySelector('a')).toBeNull();
      // 까디르 — 배지 머리도 호출 자리에서 사유를 지어내지 않는다(중립).
      expect(container.querySelector('[data-testid="channel-post-failure-badge"]')?.textContent)
        .toContain(koMessages.content.channelPostsFailureBlockedUnknown);
    });

    it('blocked — 발행·예약 상신 버튼이 비활성화되고 blocked 전용 사유가 예약 전용과 다르다', async () => {
      stubFetch({ draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1', command_status: 'blocked', failure_kind: 'connection' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(true);
      expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
      // story #3458 — 이 문구엔 이제 /organization/channels 인라인 링크(<link>...</link>)가
      // 있다. 렌더된 textContent엔 태그가 안 남으므로 비교 원문에서도 태그만 벗겨 낸다.
      expect(container.querySelector('[data-testid="channel-post-command-inflight-reason"]')?.textContent)
        .toBe(koMessages.content.channelPostsCommandInFlightReasonBlocked.replace(/<\/?link>/g, ''));
      expect(container.querySelector('[data-testid="channel-post-command-inflight-reason"]')?.textContent)
        .not.toBe(koMessages.content.channelPostsCommandInFlightReasonScheduled);
      const link = container.querySelector('[data-testid="channel-post-command-inflight-reason"] a');
      expect(link?.getAttribute('href')).toBe('/organization/channels');
    });

    // 페드루 PO 실물 확認(2026-09-04 17:22Z) — 이미 발행된 글의 회수(unpublish) 명령이
    // 만료 토큰으로 blocked면 canPublish(=view.publishable)가 false다(재발행 대상이
    // 아니므로). 이전 코드는 이 사유줄을 canPublish에 매달아 이 조합에서 "연결 화면"
    // 링크가 화면 어디에도 안 남았다 — blocked는 canPublish와 무관하게 뜬다.
    it('⭐발행 済 + command_status=blocked(unpublish 명령) — canPublish=false여도 링크 사유줄이 뜬다', async () => {
      stubFetch({
        draftDetail: {
          gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
          publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
          command_status: 'blocked', failure_kind: 'connection',
        },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(true);
      const reason = container.querySelector('[data-testid="channel-post-command-inflight-reason"]');
      expect(reason).not.toBeNull();
      expect(reason?.querySelector('a')?.getAttribute('href')).toBe('/organization/channels');
    });

    it('dead_letter — 예외라 발행 버튼이 그대로 활성(f061c1a3 前까지 유일한 재시도 경로)', async () => {
      stubFetch({ draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1', command_status: 'dead_letter' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(false);
      expect(container.querySelector('[data-testid="channel-post-command-inflight-reason"]')).toBeNull();
    });

    it('즉시 상신 버튼은 이 게이팅 밖(PO 지시가 발행·예약 상신 둘로 명시)', async () => {
      stubFetch({ draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1', command_status: 'pending' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
    });

    it('canPublish=false면 command_status와 무관하게 원래 사유(게이트 문제)만 보인다', async () => {
      stubFetch({ draftDetail: { gate_status: null, command_status: 'pending' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect(container.querySelector('[data-testid="channel-post-publish-disabled-reason"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="channel-post-command-inflight-reason"]')).toBeNull();
    });
  });
});

// story #3428(T3-M·§17-16) — 이미지 첨부 UI.
describe('ChannelPostEditPage — 이미지 첨부(T3-M, story #3428)', () => {
  it('⭐§17-16 — image_max_count=0(또는 미지원)이면 첨부 칸 자체를 그리지 않는다', async () => {
    stubFetch({ imageMaxCount: 0 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-image-attach"]')).toBeNull();
  });

  it('⭐AC1 — image_max_count=1이면 첨부 칸이 뜨고 규격 태그가 어댑터 선언값 그대로 보인다', async () => {
    stubFetch({ imageMaxCount: 1 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-image-attach"]')).not.toBeNull();
    const specTag = container.querySelector('[data-testid="channel-post-image-spec-tag"]')?.textContent ?? '';
    expect(specTag).toContain('JPEG, PNG');
    // N(페드루 PO, 2026-09-04 13:27Z) — formatFileSize(재구현 금지 헬퍼 재사용, 자동
    // 단위)로 교체 — "8.0MB"(공백 없음)가 아니라 "8.0 MB".
    expect(specTag).toContain('8.0 MB');
    expect(specTag).toContain('10:1');
    expect(specTag).toContain('320');
    expect(specTag).toContain('1440');
    // N — image_color_space가 imageSpec까지만 오고 화면엔 한 번도 안 실렸던 갭.
    expect(specTag).toContain('sRGB');
  });

  // story #3530(유나 §17-16④, PO 確定 2026-09-06) — 하한 선언(image_aspect_min>0)이면
  // 「비율 최대 X:1」이 아니라 두 경계를 보인다. IG 실값(0.8~1.91) 기준.
  it('⭐#3530 — image_aspect_min>0이면 규격 태그가 두 경계(「1:1.25 ~ 1.91:1」)를 보인다', async () => {
    stubFetch({ imageMaxCount: 1, imageAspectMin: 0.8, imageAspectMax: 1.91 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const specTag = container.querySelector('[data-testid="channel-post-image-spec-tag"]')?.textContent ?? '';
    expect(specTag).toContain('1:1.25 ~ 1.91:1');
    expect(specTag).not.toContain('비율 최대');
  });

  // story #3530 — 1/0.1은 JS에서 부동소수 오차로 9.999999999999998이 나온다(고전
  // 함정) — toFixed(2)로 반올림해 "10"(끝 0 제거)으로 정확히 떨어져야 한다.
  it('⭐#3530 — Threads류 하한 0.1(1/0.1 부동소수 오차)도 「1:10」으로 정확히 뜬다', async () => {
    stubFetch({ imageMaxCount: 1, imageAspectMin: 0.1, imageAspectMax: 10 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const specTag = container.querySelector('[data-testid="channel-post-image-spec-tag"]')?.textContent ?? '';
    expect(specTag).toContain('1:10 ~ 10:1');
  });

  it('⭐#3530 — image_aspect_min=0(미선언)이면 지금처럼 「비율 최대 {n}:1」만 보인다(회귀)', async () => {
    stubFetch({ imageMaxCount: 1, imageAspectMin: 0 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const specTag = container.querySelector('[data-testid="channel-post-image-spec-tag"]')?.textContent ?? '';
    expect(specTag).toContain('10:1');
    expect(specTag).not.toContain('~');
  });

  it('⭐업로드 성공 — 발급→PUT→confirm 3단계를 순서대로 거쳐 썸네일이 뜬다', async () => {
    stubFetch({ imageMaxCount: 1 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-image-attachment-preview"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-image-upload-error"]')).toBeNull();
  });

  // story #3519(§16-7 2부, PO 確定 2026-09-05) — confirm 성공 뒤 재조회(draft/versions
  // 단건 GET, 부수)가 격리 없이 Promise.all에 있어, 재조회 쪽이 네트워크단 reject하면
  // 바깥 catch가 "이미지 업로드 실패"로 오문구를 냈다 — 업로드 자체(confirm까지)는 이미
  // 성공했는데 사용자는 업로드가 실패한 걸로 오인한다.
  it('⭐#3519 — confirm 성공 뒤 재조회가 네트워크 reject해도 "업로드 실패" 오문구가 안 뜬다', async () => {
    stubFetch({ imageMaxCount: 1, rejectDraftRefetchAfterImageConfirm: true });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-image-upload-error"]')).toBeNull();
  });

  // B1(페드루 PO, 2026-09-04 13:26Z) — confirm이 새 버전을 만들며 서버가 approved
  // 게이트를 재오픈+reapproval_required=true로 바꿀 수 있다. 이미지 필드만 로컬 병합하면
  // 이 갱신을 놓친다 — 단건 GET을 다시 불러 gate_status/reapproval_required까지 서버
  // 값으로 통째 교체되는 것을 pin한다.
  it('⭐B1 — confirm 성공 뒤 단건 GET을 재조회해 gate_status·reapproval_required까지 서버 값으로 갱신된다', async () => {
    stubFetch({
      imageMaxCount: 1,
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      // confirm이 게이트를 재오픈한 뒤의 서버 진실.
      draftAfterImageConfirm: { gate_status: 'pending', reapproval_required: true },
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    // 업로드 전 — 승인됨이라 발행 버튼이 활성.
    expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(false);

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    // 이미지 필드(썸네일)도 여전히 반영되고, 게이트가 재오픈됐다는 서버 진실까지
    // 같이 들어와 발행 버튼이 다시 막힌다(이미지 필드만 로컬 병합했다면 여전히 활성).
    expect(container.querySelector('[data-testid="channel-post-image-attachment-preview"]')).not.toBeNull();
    expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(true);
  });

  // B2(페드루 PO, 2026-09-04 13:27Z·code-review 지적) — 이미지 업로드가 진행 중인 동안
  // 저장/즉시 상신/예약 상신 버튼이 막히는지(서로 다른 흐름이 각자 새 버전을 만들어
  // 경합하는 것을 방지). PUT 응답을 gate로 붙들어 'uploading' phase에 실제로 머무는
  // 순간을 관찰한다.
  it('⭐B2 — 이미지 업로드 진행 중(uploading)엔 저장·상신·예약 상신 버튼이 모두 비활성화되고, 끝나면 풀린다', async () => {
    let releaseUpload: (() => void) | undefined;
    const imagePutGate = new Promise<void>((resolve) => { releaseUpload = resolve; });
    stubFetch({ imageMaxCount: 1, imagePutGate });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      // requesting_url→uploading으로 넘어갈 만큼만 마이크로태스크를 흘려보낸다(PUT은
      // imagePutGate가 안 풀려 여기서 멈춰 있다).
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="channel-post-image-upload-progress"]')).not.toBeNull();
    expect((container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-image-upload-in-progress-reason"]')).not.toBeNull();

    await act(async () => {
      releaseUpload?.();
      await Promise.resolve();
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-image-upload-progress"]')).toBeNull();
    expect((container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).disabled).toBe(false);
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  // B3(페드루 PO·유나 지적, 2026-09-04 — story #3550 BE 2/2 계약 확定 뒤에도 문구
  // 자체는 무변경) — 개수는 ImageAttachmentList의 count 태그("{count}/{max}장")
  // 몫이라 이 라벨엔 여전히 "{count}장까지"류를 안 적는다(같은 정보를 두 자리에서
  // 다른 형으로 반복하지 않는다).
  it('⭐B3 — 첨부 칸 라벨이 개수를 약속하지 않는다("장까지" 문구 없음)', async () => {
    stubFetch({ imageMaxCount: 4 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const attach = container.querySelector('[data-testid="channel-post-image-attach"]');
    expect(attach?.textContent).not.toContain('장까지');
    expect(attach?.textContent).toContain(koMessages.content.channelPostsImageAttachLabel);
  });

  // ②(유나 지적, 2026-09-04) — <input type=file>는 접근 가능한 이름이 없고 브라우저
  // 기본 컨트롤 라벨이 로케일을 안 따른다. 화면엔 라벨 붙은 Button만 노출되고, input은
  // hidden이라 접근성 트리 밖에 있어야 한다.
  it('⭐②-a — 파일 입력은 hidden이고, 라벨 붙은 Button이 대신 트리거한다', async () => {
    stubFetch({ imageMaxCount: 1 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    expect(input.hidden).toBe(true);
    const trigger = container.querySelector('[data-testid="channel-post-image-attach-trigger"]');
    expect(trigger?.tagName).toBe('BUTTON');
    expect(trigger?.textContent).toBe(koMessages.content.channelPostsImageAttachTriggerCta);
  });

  it('②-a — 트리거 Button을 누르면 hidden input의 click이 위임된다', async () => {
    stubFetch({ imageMaxCount: 1 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click');
    const trigger = container.querySelector('[data-testid="channel-post-image-attach-trigger"]') as HTMLButtonElement;
    await act(async () => {
      trigger.click();
    });
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  // ③(유나 지적, 2026-09-04) — 썸네일 alt=""였던 것을 「첨부 이미지」 키로 채운다.
  it('⭐③ — 첨부 칸 미리보기 alt가 빈 문자열이 아니다', async () => {
    stubFetch({ imageMaxCount: 1 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const img = container.querySelector('[data-testid="channel-post-image-attachment-preview"]') as HTMLImageElement;
    expect(img.alt).toBe(koMessages.content.channelPostsImageAttachAlt);
  });

  // 배지 첨부 칸(페드루 PO, 2026-09-04 13:41Z) — T3-M 미리보기도 파생본을 그리므로
  // was_converted면 승인 카드와 같은 배지·같은 문구를 함께 보인다.
  it('⭐배지 첨부 칸 — was_converted=true면 첨부 칸 미리보기 아래에도 승인 카드와 같은 변환 배지가 뜬다', async () => {
    stubFetch({ imageMaxCount: 1 });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const badge = container.querySelector('[data-testid="channel-post-image-attachment-converted-badge"]')?.textContent ?? '';
    expect(badge).toContain('4000');
    expect(badge).toContain('1440');
  });

  it('⭐AC4 — CHANNEL_IMAGE_UNSUPPORTED_FORMAT(422) — 3요소(무엇이·허용목록) 문구가 조립된다', async () => {
    stubFetch({
      imageMaxCount: 1,
      onImageUploadUrl: () => ({
        status: 422,
        body: { detail: { code: 'CHANNEL_IMAGE_UNSUPPORTED_FORMAT', message: '…', content_type: 'image/gif', allowed_formats: ['image/jpeg', 'image/png'] } },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.gif', { type: 'image/gif' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-image-upload-error"]')?.textContent ?? '';
    expect(container.querySelector('[data-testid="channel-post-image-upload-error"] p')?.classList.contains('break-keep')).toBe(true); // 유나 CHANGES(PR 4773)
    expect(errorText).toContain('image/gif');
    expect(errorText).toContain('image/jpeg');
    expect(container.querySelector('[data-testid="channel-post-image-attachment-preview"]')).toBeNull();
  });

  it('⭐AC4 — CHANNEL_IMAGE_TOO_LARGE(413) — MB 단위로 3요소 문구가 조립된다(confirm 단계에서 실패)', async () => {
    stubFetch({
      imageMaxCount: 1,
      onImageConfirm: () => ({
        status: 413,
        body: { detail: { code: 'CHANNEL_IMAGE_TOO_LARGE', message: '…', size_bytes: 30000000, max_bytes: 26214400 } },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-image-upload-error"]')?.textContent ?? '';
    expect(errorText).toContain('28.6 MB');
    expect(errorText).toContain('25.0 MB');
  });

  // story #3530 REQUIRED 1(PO 재대조 2026-09-06) — 422 문구가 규격 태그와 같은 형
  // (formatAspectBound)으로 두 값을 적어야 한다 — 태그가 「1:1.25」라는데 문장이
  // 「0.8」이면 같은 수를 다른 형으로 두 번 지어내는 사고.
  it('⭐#3530 — CHANNEL_IMAGE_ASPECT_RATIO_TOO_NARROW(422) — 태그와 같은 형(「1:1.25」)으로 문구가 조립된다', async () => {
    stubFetch({
      imageMaxCount: 1,
      onImageConfirm: () => ({
        status: 422,
        body: { detail: { code: 'CHANNEL_IMAGE_ASPECT_RATIO_TOO_NARROW', message: '…', width_height_ratio: 0.5625, min_width_height_ratio: 0.8 } },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-image-upload-error"]')?.textContent ?? '';
    expect(errorText).toContain('1:1.25');
    expect(errorText).toContain('1:1.78');
    expect(errorText).not.toContain('0.8');
    expect(errorText).not.toContain('0.56');
  });

  // story #3586(BE #3933, 유나 §17-23 확定 2026-09-06) — 릴스 커버 비율 거부.
  // actual·target 둘 다 formatVideoAspectRatio(규격 태그 헬퍼)로 조립 — 날 소수
  // 금지, tolerance는 절대오차라 문장에 안 싣는다(PO 정정).
  it('⭐#3586 — CHANNEL_COVER_ASPECT_RATIO_REJECTED(422) — actual·target이 규격 태그 형(「9:16」)으로 조립된다', async () => {
    stubFetch({
      imageMaxCount: 1,
      onImageConfirm: () => ({
        status: 422,
        body: { detail: { code: 'CHANNEL_COVER_ASPECT_RATIO_REJECTED', message: '…', aspect_ratio: 1.0, target: 0.5625, tolerance: 0.05 } },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-image-upload-error"]')?.textContent ?? '';
    expect(errorText).toContain('1:1');
    expect(errorText).toContain('9:16');
    expect(errorText).not.toContain('0.5625');
    expect(errorText).not.toContain('0.05');
    expect(errorText).not.toContain('%');
  });

  it('⭐#3586 CHANGES — target/actual 중 하나라도 없으면 구멍 문장 대신 일반 경로(서버 message)', async () => {
    stubFetch({
      imageMaxCount: 1,
      onImageConfirm: () => ({
        status: 422,
        body: { detail: { code: 'CHANNEL_COVER_ASPECT_RATIO_REJECTED', message: '서버 메시지 그대로' } },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();
    const errorText = container.querySelector('[data-testid="channel-post-image-upload-error"]')?.textContent ?? '';
    expect(errorText).toContain('서버 메시지 그대로');
    expect(errorText).not.toContain('비율이');
  });

  // ⭐뮤테이션 방향 — detail target이 바뀌면 문구의 {target}도 바뀐다(하드코딩
  // "9:16" 문자열이 아니라 실제로 detail 값을 읽는다는 증거).
  it('⭐#3586 — detail target이 다른 값(4:5)이면 문구도 그 값으로 바뀐다', async () => {
    stubFetch({
      imageMaxCount: 1,
      onImageConfirm: () => ({
        status: 422,
        body: { detail: { code: 'CHANNEL_COVER_ASPECT_RATIO_REJECTED', message: '…', aspect_ratio: 1.0, target: 0.8, tolerance: 0.05 } },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-image-upload-error"]')?.textContent ?? '';
    expect(errorText).toContain('4:5');
    expect(errorText).not.toContain('9:16');
  });

  // story #3530 REQUIRED 2(유나 Design 변경요청, PO 채택 2026-09-06) — exceeded
  // 갈래도 formatAspectBound로(전엔 toFixed(1)라 IG 1.91이 「1.9」로 태그와 다른
  // 수였다) + 방향 없는 문구("이미지가 너무 길쭉합니다" — "가로가 너무 깁니다"류
  // 금지, Threads류는 정규화 비율이라 방향을 모른다).
  it('⭐#3530 REQUIRED 2 — CHANNEL_IMAGE_ASPECT_RATIO_EXCEEDED(422) — 태그와 같은 형(「1.91:1」)+방향 없는 문구', async () => {
    stubFetch({
      imageMaxCount: 1,
      onImageConfirm: () => ({
        status: 422,
        body: { detail: { code: 'CHANNEL_IMAGE_ASPECT_RATIO_EXCEEDED', message: '…', aspect_ratio: 12.5, max_aspect_ratio: 1.91 } },
      }),
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-image-upload-error"]')?.textContent ?? '';
    expect(errorText).toContain('1.91:1');
    expect(errorText).not.toContain('1.9인데');
    expect(errorText).not.toContain('가로');
    expect(errorText).not.toContain('세로');
  });
});

// story #3550(Phase2·풀스택, BE 2/2 #3910 계약 확定 2026-09-06) — 캐러셀 N장:
// 목록 로드→삭제(image_id)→재정렬(전체 집합)→422 두 문장.
describe('ChannelPostEditPage — 캐러셀 N장 목록·삭제·재정렬(story #3550)', () => {
  const IMG_1 = {
    image_id: 'img1', draft_id: DRAFT_ID, version_id: 'v1', version: 1, position: 0,
    original_width: 1000, original_height: 1000, original_bytes: 100_000,
    final_width: 1000, final_height: 1000, final_bytes: 100_000,
    was_converted: false, image_url: 'https://storage.googleapis.com/x/1.jpg',
  };
  const IMG_2 = {
    image_id: 'img2', draft_id: DRAFT_ID, version_id: 'v1', version: 1, position: 1,
    original_width: 4000, original_height: 3000, original_bytes: 5_000_000,
    final_width: 1440, final_height: 1080, final_bytes: 900_000,
    was_converted: true, image_url: 'https://storage.googleapis.com/x/2.jpg',
  };
  const IMG_3 = {
    image_id: 'img3', draft_id: DRAFT_ID, version_id: 'v1', version: 1, position: 2,
    original_width: 1000, original_height: 1000, original_bytes: 100_000,
    final_width: 1000, final_height: 1000, final_bytes: 100_000,
    was_converted: false, image_url: 'https://storage.googleapis.com/x/3.jpg',
  };

  it('⭐목록 — 초기 로드가 버전의 이미지 N장을 position 순으로 그린다', async () => {
    stubFetch({ imageMaxCount: 10, initialImages: [IMG_1, IMG_2, IMG_3] });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const items = container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]');
    expect(items.length).toBe(3);
    expect(container.querySelector('[data-testid="channel-post-image-count-tag"]')?.textContent).toBe('3 / 10장');
  });

  it('⭐삭제 — image_id로 DELETE를 호출하고 응답의 남은 목록으로 교체된다', async () => {
    let deletedId: string | null = null;
    stubFetch({
      imageMaxCount: 10, initialImages: [IMG_1, IMG_2, IMG_3],
      onImageDelete: (imageId) => {
        deletedId = imageId;
        return { status: 200, body: [{ ...IMG_1, position: 0 }, { ...IMG_3, position: 1 }] };
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const items = container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]');
    await act(async () => {
      (items[1]!.querySelector('[data-testid="channel-post-image-attachment-delete"]') as HTMLButtonElement).click();
    });
    await flush();

    expect(deletedId).toBe('img2');
    expect(container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]').length).toBe(2);
    expect(container.querySelector('[data-testid="channel-post-image-count-tag"]')?.textContent).toBe('2 / 10장');
  });

  // 카디르 QA(2026-09-06) — 삭제·재정렬은 새 버전=재승인 트리거(#3291)라
  // draft/versions 단건 GET도 다시 불러야 하는데(refreshDraftAndVersionsAfterImagesMutation),
  // 그 호출을 지워도 위 테스트는 목록 교체만 보느라 RED 0이었다 — fetch 호출
  // 횟수로 명시 pin.
  it('⭐삭제 성공 뒤 draft·versions 단건 GET을 다시 부른다(재승인 트리거 반영)', async () => {
    stubFetch({
      imageMaxCount: 10, initialImages: [IMG_1, IMG_2],
      onImageDelete: () => ({ status: 200, body: [{ ...IMG_1, position: 0 }] }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const fetchMock = globalThis.fetch as unknown as { mock: { calls: [RequestInfo | URL, RequestInit?][] } };
    const draftGetCallsBefore = fetchMock.mock.calls.filter(
      ([u]) => String(u) === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}`,
    ).length;
    const versionsGetCallsBefore = fetchMock.mock.calls.filter(
      ([u]) => String(u) === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/versions`,
    ).length;

    const items = container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]');
    await act(async () => {
      (items[0]!.querySelector('[data-testid="channel-post-image-attachment-delete"]') as HTMLButtonElement).click();
    });
    await flush();

    const draftGetCallsAfter = fetchMock.mock.calls.filter(
      ([u]) => String(u) === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}`,
    ).length;
    const versionsGetCallsAfter = fetchMock.mock.calls.filter(
      ([u]) => String(u) === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/versions`,
    ).length;
    expect(draftGetCallsAfter).toBeGreaterThan(draftGetCallsBefore);
    expect(versionsGetCallsAfter).toBeGreaterThan(versionsGetCallsBefore);
  });

  it('⭐재정렬 — 위로 이동 클릭이 전체 집합(image_ids)을 새 순서로 한 번에 보낸다', async () => {
    let reorderedIds: string[] | null = null;
    stubFetch({
      imageMaxCount: 10, initialImages: [IMG_1, IMG_2, IMG_3],
      onImageReorder: (imageIds) => {
        reorderedIds = imageIds;
        return {
          status: 200,
          body: imageIds.map((id, i) => ({ ...[IMG_1, IMG_2, IMG_3].find((img) => img.image_id === id), position: i })),
        };
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const items = container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]');
    await act(async () => {
      (items[2]!.querySelector('[data-testid="channel-post-image-attachment-move-up"]') as HTMLButtonElement).click();
    });
    await flush();

    expect(reorderedIds).toEqual(['img1', 'img3', 'img2']);
    const reorderedItems = container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]');
    expect(reorderedItems[1]!.querySelector('[data-testid="channel-post-image-attachment-preview"]')?.getAttribute('src'))
      .toBe(IMG_3.image_url);
  });

  it('⭐422 CHANNEL_POST_IMAGE_REORDER_INVALID_SET — 서버 message 그대로 렌더된다', async () => {
    stubFetch({
      imageMaxCount: 10, initialImages: [IMG_1, IMG_2],
      onImageReorder: () => ({
        status: 422, body: { detail: { code: 'CHANNEL_POST_IMAGE_REORDER_INVALID_SET', message: '이미지 집합이 일치하지 않습니다(서버 메시지 예시)' } },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const items = container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]');
    await act(async () => {
      (items[1]!.querySelector('[data-testid="channel-post-image-attachment-move-up"]') as HTMLButtonElement).click();
    });
    await flush();

    // 카디르 QA(2026-09-06) — RawDetailsToggle의 접힌 <pre>raw JSON에도 서버
    // message가 그대로 들어 있어, 바깥 Alert 전체 textContent로 재면 표시 로직이
    // 고장 나도(describeChannelImageError 분기 제거) raw만으로 우연히 통과한다 —
    // 실제 표시 요소(AlertDescription, <p>)만 좁혀 잰다.
    const errorText = container.querySelector('[data-testid="channel-post-images-action-error"] p')?.textContent ?? '';
    expect(errorText).toBe('이미지 집합이 일치하지 않습니다(서버 메시지 예시)');
    // 실패해도 목록 자체는 그대로(낙관적으로 먼저 바꾸지 않는다).
    expect(container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]').length).toBe(2);
  });

  it('⭐404 CHANNEL_POST_IMAGE_NOT_FOUND(삭제) — 서버 message 그대로 렌더된다', async () => {
    stubFetch({
      imageMaxCount: 10, initialImages: [IMG_1],
      onImageDelete: () => ({
        status: 404, body: { detail: { code: 'CHANNEL_POST_IMAGE_NOT_FOUND', message: '이미 삭제된 이미지입니다(서버 메시지 예시)' } },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const items = container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]');
    await act(async () => {
      (items[0]!.querySelector('[data-testid="channel-post-image-attachment-delete"]') as HTMLButtonElement).click();
    });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-images-action-error"] p')?.textContent ?? '';
    expect(errorText).toBe('이미 삭제된 이미지입니다(서버 메시지 예시)');
  });

  it('⭐422 CHANNEL_POST_IMAGE_COUNT_EXCEEDED(업로드) — 서버 message 그대로 업로드 에러 자리에 렌더된다', async () => {
    stubFetch({
      imageMaxCount: 1, initialImages: [IMG_1],
      onImageConfirm: () => ({
        status: 422, body: { detail: { code: 'CHANNEL_POST_IMAGE_COUNT_EXCEEDED', message: '최대 1장까지만 첨부할 수 있습니다(서버 메시지 예시)', image_max_count: 1 } },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-image-upload-error"] p')?.textContent ?? '';
    expect(errorText).toBe('최대 1장까지만 첨부할 수 있습니다(서버 메시지 예시)');
    // 실패했으니 목록은 그대로 1장.
    expect(container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]').length).toBe(1);
  });
});

// story #3564(유나 24회차 결함②·§5-2, 페드루 PO 確定 2026-09-06) — 캐러셀이 가득
// 차도(images.length>=maxCount) 「이미지 선택」 트리거가 활성 상태였다(§5-2 "그려진
// 컨트롤은 할 수 있다는 단정" 위반). maxCount=10 채널에서 검증한다.
describe('ChannelPostEditPage — 캐러셀 가득 참 트리거 비활성(story #3564)', () => {
  function makeImages(count: number) {
    return Array.from({ length: count }, (_, i) => ({
      image_id: `img${i + 1}`, draft_id: DRAFT_ID, version_id: 'v1', version: 1, position: i,
      original_width: 1000, original_height: 1000, original_bytes: 100_000,
      final_width: 1000, final_height: 1000, final_bytes: 100_000,
      was_converted: false, image_url: `https://storage.googleapis.com/x/${i + 1}.jpg`,
    }));
  }

  it('⭐9/10장 — 트리거 활성·사유 문구 없음', async () => {
    stubFetch({ imageMaxCount: 10, initialImages: makeImages(9) });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-image-attach-trigger"]') as HTMLButtonElement).disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-image-max-count-reached-reason"]')).toBeNull();
  });

  it('⭐10/10장 — 트리거 비활성 + 「최대 10장까지 첨부할 수 있어요.」', async () => {
    stubFetch({ imageMaxCount: 10, initialImages: makeImages(10) });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-image-attach-trigger"]') as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-image-max-count-reached-reason"]')?.textContent)
      .toBe('최대 10장까지 첨부할 수 있어요.');
  });

  it('⭐10장에서 한 장 삭제 — 같은 마운트에서 트리거가 재활성된다', async () => {
    stubFetch({
      imageMaxCount: 10, initialImages: makeImages(10),
      onImageDelete: () => ({ status: 200, body: makeImages(9) }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect((container.querySelector('[data-testid="channel-post-image-attach-trigger"]') as HTMLButtonElement).disabled).toBe(true);

    const items = container.querySelectorAll('[data-testid="channel-post-image-attachment-item"]');
    await act(async () => {
      (items[0]!.querySelector('[data-testid="channel-post-image-attachment-delete"]') as HTMLButtonElement).click();
    });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-image-attach-trigger"]') as HTMLButtonElement).disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-image-max-count-reached-reason"]')).toBeNull();
  });
});

// story #3575(유나 §17-23④/⑤ 확定 2026-09-06, 페드루 PO 確定) — 영상↔이미지 상호배타
// + 영상 있을 때 커버 상한 1(단, 「가득 참 비활성」은 금지 — 트리거는 안 닫고 낱말만
// 「커버 선택」→「커버 바꾸기」). 낱말은 유나 확定값 그대로 pin.
describe('ChannelPostEditPage — 영상↔이미지 상호배타 + 커버 상한 1(story #3575)', () => {
  function makeTestImages(count: number) {
    return Array.from({ length: count }, (_, i) => ({
      image_id: `simg${i + 1}`, draft_id: DRAFT_ID, version_id: 'v1', version: 1, position: i,
      original_width: 1000, original_height: 1000, original_bytes: 100_000,
      final_width: 1000, final_height: 1000, final_bytes: 100_000,
      was_converted: false, image_url: `https://storage.googleapis.com/x/s${i + 1}.jpg`,
    }));
  }

  it('⭐영상 없음·이미지 1장 — 영상 트리거 활성', async () => {
    stubFetch({ videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 10, initialImages: makeTestImages(1) });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-video-attach-trigger"]') as HTMLButtonElement).disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-video-blocked-by-images-reason"]')).toBeNull();
  });

  it('⭐영상 없음·이미지 2장 — 영상 트리거 비활성(상호배타)+사유(유나 §17-23④ 확定 낱말)', async () => {
    stubFetch({ videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 10, initialImages: makeTestImages(2) });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-video-attach-trigger"]') as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-video-blocked-by-images-reason"]')?.textContent)
      .toBe('이미지가 2장 이상이면 영상을 붙일 수 없어요. 이미지를 한 장만 남기면 그 한 장이 커버가 돼요.');
  });

  it('⭐이미지 2장에서 1장 삭제 — 같은 마운트에서 영상 트리거 재활성(3564 해제 경로 동형)', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 10, initialImages: makeTestImages(2),
      onImageDelete: () => ({ status: 200, body: makeTestImages(1) }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect((container.querySelector('[data-testid="channel-post-video-attach-trigger"]') as HTMLButtonElement).disabled).toBe(true);

    const item = container.querySelector('[data-testid="channel-post-image-attachment-item"]');
    await act(async () => {
      (item!.querySelector('[data-testid="channel-post-image-attachment-delete"]') as HTMLButtonElement).click();
    });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-video-attach-trigger"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('⭐영상 있음 — 커버 상한이 1이라 개수 태그가 「1 / 1장」', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 10, initialImages: makeTestImages(1),
      draftDetail: { video_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/x.mp4' } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-image-attach"]')?.textContent).toContain('1 / 1장');
  });

  it('⭐영상 있음·커버 1장(상한 도달) — 「가득 참 비활성」 금지: 트리거는 여전히 활성이고 라벨이 「커버 바꾸기」, 가득 참 사유는 안 뜬다', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 10, initialImages: makeTestImages(1),
      draftDetail: { video_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/x.mp4' } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-image-attach-trigger"]') as HTMLButtonElement;
    expect(trigger.disabled).toBe(false);
    expect(trigger.textContent).toBe('커버 바꾸기');
    expect(container.querySelector('[data-testid="channel-post-image-max-count-reached-reason"]')).toBeNull();
  });

  it('영상 있음·커버 0장 — 라벨은 「커버 선택」(교체할 대상이 없다)', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 10, initialImages: [],
      draftDetail: { video_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/x.mp4' } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-image-attach-trigger"]') as HTMLButtonElement).textContent)
      .toBe('커버 선택');
  });
});

// story #3538(BE #3886, 유나 §17-16⑤ PO 確定) — 이미지 필수 채널 상신 전 선알림 + 422 문구.
describe('ChannelPostEditPage — 이미지 필수 채널 선알림(story #3538)', () => {
  const REASON_TESTID = 'channel-post-image-required-reason';

  it('image_required=true·이미지 0장이면 사유가 뜨고 상신·예약 상신·저장 버튼 상태가 각각 옳다(저장만 활성)', async () => {
    stubFetch({ imageMaxCount: 1, imageRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector(`[data-testid="${REASON_TESTID}"]`)).not.toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    // 페드루 PO 明示(2026-09-06) — 저장은 이미지 필수 축과 무관(본문만 먼저 쓰고
    // 이미지는 나중에 붙이는 길을 막지 않는다).
    expect((container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('image_required=true여도 이미지가 있으면(같은 마운트에서 첨부 직후) 사유가 즉시 사라지고 상신이 풀린다', async () => {
    stubFetch({ imageMaxCount: 1, imageRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector(`[data-testid="${REASON_TESTID}"]`)).not.toBeNull();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    expect(container.querySelector(`[data-testid="${REASON_TESTID}"]`)).toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('image_required=false(Threads 등)이면 이미지 0장이어도 사유가 렌더되지 않는다', async () => {
    stubFetch({ imageMaxCount: 1, imageRequired: false });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector(`[data-testid="${REASON_TESTID}"]`)).toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('업로드 진행 중엔 「업로드 중」 사유만 뜨고 「이미지 필요」 사유와 동시에 뜨지 않는다', async () => {
    let releaseUpload: (() => void) | undefined;
    const imagePutGate = new Promise<void>((resolve) => { releaseUpload = resolve; });
    stubFetch({ imageMaxCount: 1, imageRequired: true, imagePutGate });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector(`[data-testid="${REASON_TESTID}"]`)).not.toBeNull();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // 업로드 中(0장 그대로) — 두 조건이 동시에 참일 수 있는 시점이지만 사유는 하나만.
    expect(container.querySelector('[data-testid="channel-post-image-upload-in-progress-reason"]')).not.toBeNull();
    expect(container.querySelector(`[data-testid="${REASON_TESTID}"]`)).toBeNull();

    await act(async () => {
      releaseUpload?.();
      await Promise.resolve();
    });
    await flush();

    // 업로드 완료(이미지 생김) — 둘 다 사라진다.
    expect(container.querySelector('[data-testid="channel-post-image-upload-in-progress-reason"]')).toBeNull();
    expect(container.querySelector(`[data-testid="${REASON_TESTID}"]`)).toBeNull();
  });

  it('422 CHANNEL_IMAGE_REQUIRED — 선알림과 같은 문구가 뜬다(서버 message 그대로 아님)', async () => {
    stubFetch({
      onSubmit: () => ({
        status: 422,
        body: { detail: { code: 'CHANNEL_IMAGE_REQUIRED', message: '이 채널은 이미지 1장이 필요합니다.' } },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    const alertText = container.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alertText).toContain('이미지 없이 상신할 수 없어요 — 이 채널은 이미지가 필요해요.');
  });
});

// story #3428(T5-M·§17-14) — 승인 카드 썸네일 + 자동 변환 배지.
describe('ChannelPostEditPage — 승인 카드 썸네일·배지(T5-M, story #3428)', () => {
  it('이미지 없는 초안(thumbnail_url=null)은 썸네일·배지 둘 다 안 그린다', async () => {
    stubFetch({ draftDetail: { thumbnail_url: null } as never });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-approval-thumbnail"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-image-converted-badge"]')).toBeNull();
  });

  it('⭐was_converted=true — 썸네일과 배지가 원본→최종 값 그대로 뜬다', async () => {
    stubFetch({
      draftDetail: {
        thumbnail_url: 'https://storage.googleapis.com/bucket/x.jpg',
        image_original_width: 4000, image_original_bytes: 12000000,
        image_final_width: 1440, image_final_bytes: 3100000, image_was_converted: true,
      } as never,
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-approval-thumbnail"]')).not.toBeNull();
    const badge = container.querySelector('[data-testid="channel-post-image-converted-badge"]')?.textContent ?? '';
    expect(badge).toContain('4000');
    expect(badge).toContain('1440');
    expect(badge).toContain('11.4 MB');
    expect(badge).toContain('3.0 MB');
  });

  it('⭐was_converted=false — 썸네일은 뜨되 배지는 안 뜬다(원본=최종)', async () => {
    stubFetch({
      draftDetail: {
        thumbnail_url: 'https://storage.googleapis.com/bucket/x.jpg',
        image_original_width: 800, image_original_bytes: 500000,
        image_final_width: 800, image_final_bytes: 500000, image_was_converted: false,
      } as never,
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-approval-thumbnail"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-image-converted-badge"]')).toBeNull();
  });

  // story #3563(유나 24회차 결함 실측 — PO Test Org 초안 8544d936, 페드루 PO 確定
  // 2026-09-06) — 너비는 그대로(1080→1080)인데 용량만 줄어든 실사고 재현. 「A → B」는
  // 두 값이 다르다는 약속(§13-3-1)이라 안 바뀐 너비는 그 형으로 적지 않는다.
  it('⭐너비는 그대로·용량만 바뀜 — 「1080px → 1080px」가 안 뜨고 용량 조각만 뜬다(유나 24회차 재현)', async () => {
    stubFetch({
      draftDetail: {
        thumbnail_url: 'https://storage.googleapis.com/bucket/x.jpg',
        image_original_width: 1080, image_original_bytes: 30000,
        image_final_width: 1080, image_final_bytes: 29500, image_was_converted: true,
      } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const badge = container.querySelector('[data-testid="channel-post-image-converted-badge"]')?.textContent ?? '';
    expect(badge).not.toContain('1080px → 1080px');
    expect(badge).toBe('이 채널 규격에 맞춰 자동 변환됐어요: 용량 29.3 KB → 28.8 KB');
  });
});

// story #3428(§17-15, PO 확定 2026-09-04 12:19Z) — processing_kind 오버레이 우선순위
// 진리표 4행. processing_kind='awaiting_container'는 실데이터에서 항상 publication_
// status='container_created'와 함께 온다(BE 620beefc 판정식) — 즉 partialSuccess와
// 근본 상태를 공유하는 게 실제 겹침이다(행1). 그 겹침이 없을 때(processing_kind=null)
// 기존 partialSuccess/publicationFailed 분기는 무회귀(행2·3). unpublished는
// processing_kind와 절대 안 겹쳐야 하지만(published 이후에만 성립) 데이터 결함으로
// 겹치는 경우까지 unpublished를 우선한다(행4).
describe('ChannelPostEditPage — §17-15 processing_kind 오버레이 우선순위 진리표(story #3428)', () => {
  it('행1 — processing_kind=awaiting_container(+container_created) → 이어서 처리 중만, partialSuccess는 억제', async () => {
    stubFetch({ draftDetail: { publication_status: 'container_created', processing_kind: 'awaiting_container' } as never });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-awaiting-container-notice"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-partial-success-notice"]')).toBeNull();
  });

  // story #3402 갭(페드루 지시, 2026-09-10) — 실데이터는 processing_kind='awaiting_
  // container'에 항상 command_status='pending'이 딸려 온다(위 주석 — BE 620beefc
  // 판정식). 그 조합에서 FailureActionBadge(「자동으로 이어서 처리 중이에요.」)가
  // 알림(그 문장을 글자 그대로 포함)과 겹쳐 서던 걸 배지 쪽만 억제한다. 뮤테이션
  // 대상: page.tsx의 `failureAction.kind !== 'processing'` 가드를 걷으면 이 테스트가
  // RED(문장이 정확히 1회가 아니라 2회 나옴)여야 한다.
  it('행1-b — command_status=pending도 같이 오면(실데이터 형) 겹치는 문장이 정확히 1회만 선다', async () => {
    stubFetch({
      draftDetail: {
        publication_status: 'container_created',
        processing_kind: 'awaiting_container',
        command_status: 'pending',
      } as never,
    });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-awaiting-container-notice"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-failure-badge"]')).toBeNull();
    const occurrences = container.textContent?.split(koMessages.content.channelPostsFailureProcessing).length ?? 0;
    expect(occurrences - 1).toBe(1);
  });

  it('행2 — processing_kind=null·container_created → partialSuccess 그대로(무회귀)', async () => {
    stubFetch({ draftDetail: { publication_status: 'container_created', processing_kind: null } as never });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-partial-success-notice"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-awaiting-container-notice"]')).toBeNull();
  });

  it('행3 — processing_kind=null·failed → publicationFailed 그대로(무회귀)', async () => {
    stubFetch({ draftDetail: { publication_status: 'failed', error_code: 'CHANNEL_PUBLISH_PROVIDER_ERROR', processing_kind: null } as never });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-publication-failed-notice"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-awaiting-container-notice"]')).toBeNull();
  });

  it('행4 — unpublished + processing_kind(데이터 결함으로 동시 참) → unpublished 우선', async () => {
    stubFetch({ draftDetail: { publication_status: 'unpublished', processing_kind: 'awaiting_container' } as never });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-unpublished-notice"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-awaiting-container-notice"]')).toBeNull();
  });

  // story #3426 후속(페드루 지시·유나 435fd06d 실측, 2026-09-10) — 「회수됨」 오버레이도
  // 같은 결함(채널 무관 「Threads」 하드코딩)이 있었다. sandbox 초안으로 렌더해 그 채널의
  // 라벨로 보간되는지 잰다. 뮤테이션 대상: 위 확認 다이얼로그 테스트와 같은 자리(page.tsx의
  // 보간 인자)를 걷으면 이 테스트도 함께 RED가 되어야 한다.
  it('⭐행5(신규) — 회수됨 오버레이도 sandbox 초안은 「Threads」가 아니라 그 채널 라벨', async () => {
    stubFetch({ draftDetail: { channel: 'sandbox', publication_status: 'unpublished', processing_kind: null } as never });
    await act(async () => {
      root.render(wrap(<ChannelPostEditPage />));
    });
    await flush();

    const notice = container.querySelector('[data-testid="channel-post-unpublished-notice"]');
    expect(notice?.textContent).toBe(
      koMessages.content.channelPostsUnpublishedNotice.replace('{channel}', koMessages.channelConnect.channelLabelSandbox),
    );
    expect(notice?.textContent).not.toContain(koMessages.channelConnect.channelThreads);
  });
});

// story 15e481ce(#3453 AC2, 유나 §14-2) — "같은 스토리의 글"(정방향, 상세 머리).
// story #3457 후속(BE #3817 착지분) — source_title이 이제 단건 GET 응답에 직접
// 실려 별도 왕복(구 site-posts/drafts/{id}/versions)이 없다 — 이 스위트가 그 제거를
// pin한다(네트워크 호출 수 assert). staleness 배지(유나 정본 2026-09-04 20:57Z, #3453
// AC3 후속 페드루 PO 確定 2026-09-05로 판정 서버 이관) — source_changed 하나만 본다.
describe('ChannelPostEditPage — 같은 스토리의 글 + 배지(story 15e481ce AC2·#3457/#3453 AC3 후속, §14-2/§11-5)', () => {
  it('source_content_item_id가 없으면(정상값) 이 줄 자체가 안 그려진다', async () => {
    stubFetch({});
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-source-link"]')).toBeNull();
  });

  it('⭐source_title이 응답에 직접 실려 오면 별도 왕복 없이 "같은 스토리의 글" 링크로 보인다("원문" 단정 아님)', async () => {
    stubFetch({
      draftDetail: { source_content_item_id: 'site-1', source_title: '9월 실험 회고' },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const el = container.querySelector('[data-testid="channel-post-source-link"]');
    expect(el?.textContent).toContain(koMessages.content.channelPostsSourceLabel);
    expect(el?.textContent).toContain('9월 실험 회고');
    expect(el?.querySelector('a')?.getAttribute('href')).toBe('/content/site-1');
    // 구 워크어라운드(site-posts/drafts/{id}/versions)로의 호출이 0건 — 왕복 제거 pin.
    const urls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c: unknown[]) => String(c[0]));
    expect(urls.some((u) => u.includes('/site-posts/drafts/site-1/versions'))).toBe(false);
  });

  it('source_changed가 null(모른다, 레거시 파생분)이면 배지를 안 그린다', async () => {
    stubFetch({
      draftDetail: {
        source_content_item_id: 'site-1', source_title: '9월 실험 회고', source_changed: null,
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-source-changed-badge"]')).toBeNull();
  });

  it('source_changed가 false(원문 안 바뀜)면 배지를 안 그린다', async () => {
    stubFetch({
      draftDetail: {
        source_content_item_id: 'site-1', source_title: '9월 실험 회고', source_changed: false,
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-source-changed-badge"]')).toBeNull();
  });

  it('⭐source_changed=true(미발행)면 「만든 뒤 바뀜」 배지가 "같은 스토리의 글" 줄 옆에 뜬다', async () => {
    stubFetch({
      draftDetail: {
        source_content_item_id: 'site-1', source_title: '9월 실험 회고', source_changed: true,
        publication_status: null,
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const sourceLine = container.querySelector('[data-testid="channel-post-source-link"]');
    const badge = sourceLine?.querySelector('[data-testid="channel-post-source-changed-badge"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe(koMessages.content.channelPostsSourceChangedBadge);
    // 유나 정본 — StatusChip 색 톤이 아니라 SandboxTestBadge와 같은 무채 테두리(border-border).
    expect(badge?.className).toContain('border-border');
    expect(badge?.className).not.toContain('bg-warning');
    expect(badge?.className).not.toContain('bg-destructive');
  });

  it('⭐source_changed=true(발행됨)면 기록형 「만들 때 버전 그대로」 배지로 갈린다(유나 §14-4 — "바뀌었습니다"는 고치려 든다)', async () => {
    stubFetch({
      draftDetail: {
        source_content_item_id: 'site-1', source_title: '9월 실험 회고', source_changed: true,
        publication_status: 'published',
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const badge = container.querySelector('[data-testid="channel-post-source-changed-badge"]');
    expect(badge?.textContent).toBe(koMessages.content.channelPostsSourceChangedBadgePublished);
    expect(badge?.textContent).not.toBe(koMessages.content.channelPostsSourceChangedBadge);
  });
});

// story #3454(유나 발견, PR#3798 Design review) — 서버 원문 raw가 8곳(저장·상신·이미지
// 업로드·발행·회수·재시도 + 유나가 안 짚은 회수 하나까지 §4-1과 같은 결함이라 함께 고침)
// 전부에서 담기만 하고 그리는 자리가 없던 것을 RawDetailsToggle(공용, content/[draftId]
// /page.tsx §4-1에서 뽑음)로 채운다. raw가 있으면 접힌 토글 렌더·펼치면 원문 노출·raw가
// 없으면(네트워크 예외 등) 토글 자체가 없는 것까지 각 자리에서 pin한다.
describe('ChannelPostEditPage — 서버 원문 접기(RawDetailsToggle, story #3454)', () => {
  function findRawToggle(root: ParentNode) {
    return [...root.querySelectorAll('details')].find(
      (d) => d.querySelector('summary')?.textContent === koMessages.content.errorRawDetailsToggle,
    );
  }

  it('⭐저장 실패 — raw 토글이 접힌 채로 뜨고, 펼치면 서버 원문(code+message)이 그대로 보인다', async () => {
    stubFetch({
      onSave: () => ({ status: 422, body: { detail: { code: 'SOME_SAVE_ERROR', message: '저장 실패 원문' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const saveBtn = container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement;
    await act(async () => { saveBtn.click(); });
    await flush();

    const toggle = findRawToggle(container);
    expect(toggle).not.toBeUndefined();
    expect(toggle?.hasAttribute('open')).toBe(false);
    expect(toggle?.querySelector('pre')?.textContent).toBe(JSON.stringify({ code: 'SOME_SAVE_ERROR', message: '저장 실패 원문' }));
  });

  it('상신 실패(비-GATE_ALREADY_HELD) — raw 토글이 뜬다', async () => {
    stubFetch({
      onSubmit: () => ({ status: 500, body: { detail: { code: 'SOME_SUBMIT_ERROR', message: '상신 실패 원문' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    expect(findRawToggle(container)).not.toBeUndefined();
  });

  // story #3560(concept_approval, 페드루 PO 確定 2026-09-06 · 유나 리뷰 정정
  // PR#3927 CHANGES) — 미승인 컨셉 게이트로 submit 자체가 막힌다. 서버는 이
  // 코드에 message를 안 보내므로(형제 코드들과 달리) 화면이 문장을 직접 짓는다
  // (유나 §17-24 확定 낱말) — labelKey 등재 없이 t('submitFailed') 일반문구로
  // 떨어지면 이 테스트가 RED.
  it('⭐CONCEPT_NOT_APPROVED — 화면이 직접 지은 문장을 사유줄에 낸다(서버가 message를 안 보낸다)', async () => {
    stubFetch({
      onSubmit: () => ({ status: 422, body: { detail: { code: 'CONCEPT_NOT_APPROVED' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('컨셉 결재를 아직 받지 못해 상신할 수 없어요. 결재가 끝난 뒤 다시 상신해 주세요.');
  });

  it('이미지 업로드 실패 — raw 토글이 뜬다', async () => {
    stubFetch({
      imageMaxCount: 1,
      onImageUploadUrl: () => ({ status: 422, body: { detail: { code: 'CHANNEL_IMAGE_UNSUPPORTED_FORMAT', message: '…', content_type: 'image/gif', allowed_formats: ['image/png'] } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-image-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.gif', { type: 'image/gif' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    expect(findRawToggle(container)).not.toBeUndefined();
  });

  it('발행 실패 — raw 토글이 뜬다', async () => {
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status: 502, body: { detail: { code: 'CHANNEL_PUBLISH_PROVIDER_ERROR', message: '발행 실패 원문' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const btn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();

    expect(findRawToggle(container)).not.toBeUndefined();
  });

  // 유나 Design FAIL(PR#3801 코멘트 5543611743, 페드루 PO 실물 대조) — 8곳 중
  // cancelScheduledResult 하나가 raw 자체를 안 담았다(핸들러가 info를 쥐고도 버림).
  it('⭐예약 취소 실패 — raw 토글이 뜬다(유나 FAIL — 8번째 자리)', async () => {
    stubFetch({
      draftDetail: { gate_status: 'pending', reapproval_required: false, command_status: 'pending' },
      onCancelScheduled: () => ({ status: 500, body: { detail: { code: 'SOME_CANCEL_ERROR', message: '예약 취소 실패 원문' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-cancel-scheduled-button"]') as HTMLButtonElement;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsCancelScheduledConfirmAction);
    await act(async () => { confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(findRawToggle(container)).not.toBeUndefined();
  });

  it('⭐회수 실패 — raw 토글이 뜬다(티켓 밖 발견 — retryResult와 같은 결함이라 같이 고침)', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://x', published_at: '2026-09-04T00:00:00Z',
      },
      onUnpublish: () => ({ status: 500, body: { detail: { code: 'SOME_UNPUBLISH_ERROR', message: '회수 실패 원문' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const trigger = container.querySelector('[data-testid="channel-post-unpublish-button"]') as HTMLButtonElement;
    await act(async () => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    const confirmButton = [...document.body.querySelectorAll('button')].filter((b) => b !== trigger).find((b) => b.textContent === koMessages.content.channelPostsUnpublishConfirmAction);
    await act(async () => { confirmButton?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(findRawToggle(container)).not.toBeUndefined();
  });

  it('⭐재시도 실패 — raw 토글이 뜬다(retryResult에 raw 필드 자체가 없던 것을 이 스토리에서 추가)', async () => {
    stubFetch({
      draftDetail: { command_status: 'dead_letter', command_id: 'cmd-1' },
      onRetry: () => ({ status: 403, body: { detail: { code: 'CHANNEL_POST_PUBLISH_HUMAN_ONLY', message: '재시도 실패 원문' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const retryBtn = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement;
    await act(async () => { retryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();
    const confirmBtn = [...document.body.querySelectorAll('button')].filter((b) => b !== retryBtn).find((b) => b.textContent === koMessages.content.channelPostsRetryConfirmAction) as HTMLButtonElement;
    await act(async () => { confirmBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await flush();

    expect(findRawToggle(container)).not.toBeUndefined();
  });

  it('네트워크 예외(raw 자체가 없음) — 토글이 그려지지 않는다(지어내지 않는다)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}`) {
        return { ok: true, status: 200, json: async () => ({ data: DRAFT_DETAIL, error: null, meta: null }) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts/${DRAFT_ID}/versions`) {
        return { ok: true, status: 200, json: async () => ({ data: [VERSION_1], error: null, meta: null }) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-connections`) {
        return { ok: true, status: 200, json: async () => ({ data: [], error: null, meta: null }) };
      }
      if (url === `/api/organizations/${ORG_ID}/channel-posts/drafts` && init?.method === 'POST') {
        throw new Error('network down');
      }
      throw new Error('unexpected fetch: ' + url);
    }));
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const saveBtn = container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement;
    await act(async () => { saveBtn.click(); });
    await flush();

    expect(container.textContent).toContain(koMessages.content.editSaveFailed);
    expect(findRawToggle(container)).toBeUndefined();
  });
});

// story #3472 2부(BE 3471/#3825 계약, 유나 §16-7 정본 2026-09-05) — 조직 콘텐츠
// 규칙 위반이 이 초안 화면에 어떻게 서는지. BE가 아직 병합 전이라 stub fetch로
// 계약(violations[{code,field,value,hint_key,settings_path}])만 먼저 검증한다.
describe('ChannelPostEditPage — 콘텐츠 규칙 위반 표시(story #3472 2부, §16-7)', () => {
  it('⭐저장 응답의 violations[] — 그 필드(text) 아래에만 표시되고 링크는 콘텐츠 규칙으로 간다', async () => {
    stubFetch({
      onSave: () => ({
        status: 201,
        body: {
          draft_id: DRAFT_ID, version_id: 'v2', version: 2,
          violations: [{ code: 'banned_term', field: 'text', value: '무료 보장', hint_key: 'x', settings_path: '/organization/content-rules' }],
        },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const saveBtn = container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement;
    await act(async () => { saveBtn.click(); });
    await flush();

    const textViolation = container.querySelector('[data-testid="channel-post-rule-violation-text"]');
    expect(textViolation?.textContent).toContain('무료 보장');
    expect(textViolation?.textContent).toBe(koMessages.content.contentRuleBannedTermBlockedHint.replace('{value}', '무료 보장') + ' ' + koMessages.content.contentRuleLinkLabel);
    expect(textViolation?.querySelector('a')?.getAttribute('href')).toBe('/organization/content-rules');
    // link_url 자리엔 안 새는지(필드별 분리).
    expect(container.querySelector('[data-testid="channel-post-rule-violation-link"]')).toBeNull();
  });

  it('⭐settings_path가 FE가 모르는 값이면 링크를 안 그린다(경로 결정권을 BE로 넘기지 않는다)', async () => {
    stubFetch({
      onSave: () => ({
        status: 201,
        body: { violations: [{ code: 'banned_term', field: 'text', value: 'x', hint_key: 'x', settings_path: '/some/other/path' }] },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const saveBtn = container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement;
    await act(async () => { saveBtn.click(); });
    await flush();
    const textViolation = container.querySelector('[data-testid="channel-post-rule-violation-text"]');
    expect(textViolation?.querySelector('a')).toBeNull();
  });

  it('utm_missing — link_url 필드 아래에 「직접 적어야」 문구가 값(콤마→「·」재조인) 보간돼 뜬다(story #3546)', async () => {
    stubFetch({
      onSave: () => ({
        status: 201,
        body: { violations: [{ code: 'utm_missing', field: 'link_url', value: 'utm_source,utm_campaign', hint_key: 'x', settings_path: '/organization/content-rules' }] },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const saveBtn = container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement;
    await act(async () => { saveBtn.click(); });
    await flush();
    const expectedHint = koMessages.content.contentRuleUtmMissingBlockedHint.replace('{value}', 'utm_source·utm_campaign');
    expect(container.querySelector('[data-testid="channel-post-rule-violation-link"]')?.textContent)
      .toContain(expectedHint);
    expect(expectedHint).not.toContain('없습니다');
    expect(container.querySelector('[data-testid="channel-post-rule-violation-text"]')).toBeNull();
  });

  it('⭐위반이 있으면 상신·예약상신 버튼이 비활성이고, 버튼 밖에 개수가 뜬다("이대로는 상신할 수 없습니다")', async () => {
    stubFetch({
      onSave: () => ({ status: 201, body: { violations: [{ code: 'banned_term', field: 'text', value: 'x', hint_key: 'x', settings_path: '/organization/content-rules' }] } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const saveBtn = container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement;
    await act(async () => { saveBtn.click(); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-rule-violation-blocked-reason"]')?.textContent)
      .toBe(koMessages.content.contentRuleSubmitBlockedHint.replace('{count}', '1'));
  });

  it('⭐상신 422 CONTENT_RULE_VIOLATION — 새 배너를 안 만들고 필드 옆 목록만 서버 응답으로 갱신한다', async () => {
    stubFetch({
      onSubmit: () => ({
        status: 422,
        body: {
          error: {
            code: 'CONTENT_RULE_VIOLATION', rules_version: 3,
            violations: [{ code: 'utm_missing', field: 'link_url', value: '', hint_key: 'x', settings_path: '/organization/content-rules' }],
          },
        },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-rule-violation-link"]')?.textContent)
      .toContain(koMessages.content.contentRuleUtmMissingBlockedHint.replace('{value}', ''));
    // 일반 오류 배너(submitResult)로는 안 뜬다 — 같은 말을 두 번 안 한다.
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('위반이 없으면 저장·상신이 평소대로(회귀 0)', async () => {
    stubFetch({});
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-rule-violation-text"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-rule-violation-blocked-reason"]')).toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  // story #3514(lint-on-read, doc a0da40c9, PO 確定 2026-09-05) — 유나 13회차 ③ 관찰:
  // 규칙이 바뀐 뒤 기존 초안을 «열기만» 하면(저장·상신 없이) 위반 목록·상신 비활성이
  // 이미 서야 한다. 이 화면은 로드 시 이미 단건 GET을 부르므로(#3402) 그 응답의
  // violations를 그대로 초기값으로 쓰면 되는 자리 — save/submit 흐름과 별개로 검증.
  it('⭐로드만으로(저장·상신 없이) 단건 GET의 violations가 필드 옆 목록·상신 비활성으로 선다', async () => {
    stubFetch({
      draftDetail: {
        violations: [{ code: 'banned_term', field: 'text', value: '무료 보장', hint_key: 'x', settings_path: '/organization/content-rules' }],
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-rule-violation-text"]')?.textContent).toContain('무료 보장');
    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-rule-violation-blocked-reason"]')).not.toBeNull();
  });
});

describe('ChannelPostEditPage — 성과 인사이트 블록(story #3499, BE #3844 조각4 의존)', () => {
  // story #3525(PO 確定 2026-09-06 재대조) — publication_id는 이제 permalink 등과
  // 구조적으로 같은 객체(published_pub)에서 나와 함께 없거나 함께 있어야 한다
  // (#3879). 이 시나리오(permalink 있음+publication_id 없음)는 그 계약이 성립하기
  // 전(BE #3844 조각4 미착지) 상정이었으나, 지금은 publication_id 자체가 발행됨
  // 카드 전체의 유일한 렌더 조건이라 — 블록 통째로 미렌더가 맞는 동작이다.
  it('⭐#3525 — publication_id 없으면 발행됨 카드(댓글·인사이트·permalink) 전체가 안 뜬다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://threads.net/@x/1', external_id: 'media-1',
        published_at: '2026-09-04T00:00:00Z', publication_id: null,
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-published-info"]')).toBeNull();
    expect(container.querySelector('[data-testid="content-insight-info"]')).toBeNull();
  });

  it('publication_id 있음 — published 블록 안에 인사이트를 그리고 서버 값을 그대로 보인다(조립·판정 0)', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://threads.net/@x/1', external_id: 'media-1',
        published_at: '2026-09-04T00:00:00Z', publication_id: 'cp-1',
      },
      insightSnapshots: [
        {
          normalized: { impressions: 200, reach: 0, views: null, engagements: null, clicks: null, spend: null, conversions: null },
          captured_at: '2026-09-05T00:00:00Z', status: 'captured', due_at: '2026-09-05T00:00:00Z', source: 'threads',
        },
      ],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const published = container.querySelector('[data-testid="channel-post-published-info"]')!;
    const insight = published.querySelector('[data-testid="content-insight-info"]');
    expect(insight).not.toBeNull();
    const values = Array.from(insight!.querySelectorAll('[data-testid="insight-metric-value"]')).map((el) => el.textContent);
    expect(values).toContain('200');
    expect(values).toContain('0');
  });
});

// story #3525(PO 確定 재대조 2026-09-06, 유나 §22-12) — 발행됨 카드가 view.status가
// 아니라 draft.publication_id 하나로 서는지, 그리고 reapproval_required일 때만
// "마지막 발행 버전" 안내 한 줄이 뜨는지.
describe('ChannelPostEditPage — 발행됨 카드 렌더 조건(story #3525)', () => {
  const V2_PENDING_BUT_PUBLISHED = {
    gate_status: 'pending', reapproval_required: true, sealed_content_sha256: 'h1', body_sha256: 'h2',
    publication_status: 'published', permalink: 'https://threads.net/@x/1', external_id: 'media-1',
    published_at: '2026-09-04T00:00:00Z', publication_id: 'cp-1',
  } as const;

  it('⭐reapproval_required=true+publication_id 있음 — view.status가 published가 아니어도 카드가 뜨고 "마지막 발행 버전" 안내가 함께 보인다', async () => {
    stubFetch({ draftDetail: V2_PENDING_BUT_PUBLISHED });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-published-info"]')).not.toBeNull();
    expect(container.querySelector('a[href="https://threads.net/@x/1"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-published-info-last-published-notice"]')).not.toBeNull();
  });

  it('⭐발행됨(재승인 불요)+publication_id 있음 — 카드는 뜨지만 "마지막 발행 버전" 안내는 없다(같은 버전이라 노이즈)', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', reapproval_required: false, sealed_content_sha256: 'h1', body_sha256: 'h1',
        publication_status: 'published', permalink: 'https://threads.net/@x/1', external_id: 'media-1',
        published_at: '2026-09-04T00:00:00Z', publication_id: 'cp-1',
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-published-info"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-published-info-last-published-notice"]')).toBeNull();
  });

  it('⭐publication_id 없음 — reapproval_required와 무관하게 카드 자체가 안 뜬다(회귀)', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'pending', reapproval_required: true, sealed_content_sha256: 'h1', body_sha256: 'h2',
        publication_status: null, permalink: null, external_id: null, published_at: null, publication_id: null,
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-published-info"]')).toBeNull();
  });
});

// story #3517(Phase2·FE, BE #3865 조각①, 그라운딩 ① 삽입 지점) — 발행됨 오버레이 안,
// InsightSnapshotBlock과 같은 조건(publication_id 있을 때만).
describe('ChannelPostEditPage — 댓글 섹션(story #3517)', () => {
  const PUBLISHED_DRAFT = {
    gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
    publication_status: 'published', permalink: 'https://threads.net/@x/1', external_id: 'media-1',
    published_at: '2026-09-04T00:00:00Z', publication_id: 'cp-1',
  } as const;

  it('publication_id 없으면 댓글 섹션 자체를 안 그린다', async () => {
    stubFetch({ draftDetail: { ...PUBLISHED_DRAFT, publication_id: null } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="comments-section"]')).toBeNull();
  });

  it('last_collected_at=null — uncollected 얼굴("아직 수집 전")', async () => {
    stubFetch({ draftDetail: PUBLISHED_DRAFT, commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const published = container.querySelector('[data-testid="channel-post-published-info"]')!;
    expect(published.querySelector('[data-testid="comments-face-uncollected"]')).not.toBeNull();
  });

  it('댓글 GET 500 — error 얼굴("불러오지 못했습니다"), 화면 전체는 안 막힌다', async () => {
    stubFetch({ draftDetail: PUBLISHED_DRAFT, commentsStatus: 500 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const published = container.querySelector('[data-testid="channel-post-published-info"]')!;
    expect(published.querySelector('[data-testid="comments-face-error"]')).not.toBeNull();
    // 화면 전체는 안 막혔다 — permalink 등 주 데이터가 그대로 보인다.
    expect(container.querySelector('a[href="https://threads.net/@x/1"]')).not.toBeNull();
  });

  it('댓글 n건 — 목록·작성자·본문이 서버 응답 그대로 뜬다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '좋은 글이네요',
          external_created_at: '2026-09-05T09:00:00Z', captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
        }],
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const published = container.querySelector('[data-testid="channel-post-published-info"]')!;
    expect(published.querySelector('[data-testid="comments-item-author"]')?.textContent).toBe('홍길동');
    expect(published.querySelector('[data-testid="comment-body-text"]')?.textContent).toContain('좋은 글이네요');
  });

  // story #3517(BE #3867 조각②, PO 確定 2026-09-05) — 행 액션 재도입.
  it('「스토리로 전환」 클릭 — 다이얼로그가 열리고 실 BFF로 전환된다(성공 시 story 링크)', async () => {
    let captured: unknown = null;
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '이 부분 설명이 부족해요',
          external_created_at: '2026-09-05T09:00:00Z', captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
        }],
      },
      onCommentFollowUp: (body) => { captured = body; return { status: 201, body: { story_id: 'story-42' } }; },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-item-convert-to-task"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    const submitBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === koMessages.content.commentsConvertSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();
    expect(captured).toMatchObject({ title: expect.stringContaining('[댓글]') });
    expect(document.querySelector('[data-testid="comments-convert-success-link"]')?.getAttribute('href')).toBe('/flow?story=story-42');
  });

  // story #3517(PO 정정 2026-09-05) — postTitle 1순위는 draft.source_title(원문에서
  // 파생된 글이면 이미 실려 있다) — 본문 앞부분 대용보다 우선한다.
  it('「스토리로 전환」 제목 prefill — source_title이 있으면 그걸 쓴다(본문 대용보다 우선)', async () => {
    stubFetch({
      draftDetail: { ...PUBLISHED_DRAFT, source_title: '9월 실험 회고' },
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: 'x', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-item-convert-to-task"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    const titleInput = document.querySelector('#comments-convert-title') as HTMLInputElement;
    expect(titleInput.value).toBe('[댓글] 9월 실험 회고');
  });

  it('「스토리로 전환」 403(에이전트 차단) — 서버 문구가 그대로 뜬다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: 'x', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
      onCommentFollowUp: () => ({ status: 403, body: { detail: { code: 'COMMENT_REPLY_HUMAN_ONLY', message: '이 액션은 휴먼 멤버만 가능합니다.' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-item-convert-to-task"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    const submitBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === koMessages.content.commentsConvertSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();
    expect(document.querySelector('[data-testid="comments-convert-error"]')?.textContent).toBe('이 액션은 휴먼 멤버만 가능합니다.');
  });

  // story #3601(디디 전수 표 2026-09-07) — 실 BE 봉투({error:{message}})로도 서버
  // 문구가 그대로 보인다(예전엔 body?.detail?.message만 읽어 이 자리에서 늘 폴백
  // 「commentsActionErrorGeneric」으로만 떨어졌다).
  it('「스토리로 전환」 403 — 실 봉투({error:{message}})로도 서버 문구가 그대로 뜬다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: 'x', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
      onCommentFollowUp: () => ({ status: 403, body: { data: null, error: { code: 'COMMENT_REPLY_HUMAN_ONLY', message: '이 액션은 휴먼 멤버만 가능합니다.' }, meta: null } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-item-convert-to-task"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    const submitBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === koMessages.content.commentsConvertSubmit) as HTMLButtonElement;
    await act(async () => { submitBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();
    expect(document.querySelector('[data-testid="comments-convert-error"]')?.textContent).toBe('이 액션은 휴먼 멤버만 가능합니다.');
  });

  it('「답변」 클릭 — 초안 저장→상신까지 실 BFF로 진행되고 성공 문구가 뜬다', async () => {
    let draftedText = '';
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 재입고되나요?', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
      onCommentReplyDraft: (body) => {
        draftedText = (body as { text: string }).text;
        return { status: 201, body: { id: 'reply-1', comment_id: 'c1', text: draftedText, status: 'draft', gate_id: null, external_reply_id: null, external_reply_url: null, last_error: null, target_comment_state: null } };
      },
      onCommentReplySubmit: () => ({
        status: 200,
        body: { id: 'reply-1', comment_id: 'c1', text: draftedText, status: 'pending', gate_id: 'gate-1', external_reply_id: null, external_reply_url: null, last_error: null, target_comment_state: 'current' },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(textarea, '다음 주 월요일에 재입고됩니다'); textarea.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (document.querySelector('[data-testid="comments-reply-draft-button"]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();
    await act(async () => { (document.querySelector('[data-testid="comments-reply-submit-button"]') as HTMLButtonElement).click(); });
    await flush();
    expect(document.querySelector('[data-testid="comments-reply-sealed-text"]')?.textContent).toBe('다음 주 월요일에 재입고됩니다');
  });

  // story #3544 조각⑧(유나 §22-15 ⑧, PO 確定 2026-09-06) — voided(봉인 불일치)
  // 「다시 상신」 전용 prefill. 일반 「답변」과 달리 다이얼로그가 열리기 전에
  // 단건 GET으로 «지금 답변» 원문을 가져와 채운다(BFF passthrough 기존 라우트
  // 재사용, BE 신설 0). 「승인한 답변」과의 diff는 만들지 않는다(못 하는 것).
  it('⭐「다시 상신」 클릭 — 단건 GET으로 지금 답변 원문을 가져와 textarea를 prefill한다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          reply: {
            id: 'reply-1', status: 'failed', external_reply_url: null, command_id: 'cmd-1',
            command_status: 'voided', failure_kind: null, next_attempt_at: null, reason_code: 'GATE_NOT_APPROVED_OR_RESEALED',
          },
        }],
      },
      onCommentReplyGet: () => ({
        status: 200,
        body: { id: 'reply-1', comment_id: 'c1', text: '승인 뒤 바뀐 지금 답변', status: 'failed', gate_id: 'gate-1', external_reply_id: null, external_reply_url: null, last_error: '봉인 불일치', target_comment_state: null },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const resubmitBtn = container.querySelector('[data-testid="comments-item-reply-resubmit-button"]') as HTMLButtonElement;
    await act(async () => { resubmitBtn.click(); });
    await flush();

    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    expect(textarea.value).toBe('승인 뒤 바뀐 지금 답변');
    // story #3544 후속⑨ — 성공했으면 「불러오지 못했습니다」 줄은 안 뜬다.
    expect(document.querySelector('[data-testid="comments-reply-prefill-fetch-failed"]')).toBeNull();
  });

  it('⭐「다시 상신」인데 단건 GET이 실패하면(레이스) 빈 칸으로 열리고, 후속⑨(유나 관찰) — 「불러오지 못했습니다」 한 줄이 textarea 위에 뜬다(일반 답변의 원래 빈 칸과 구분)', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          reply: {
            id: 'reply-1', status: 'failed', external_reply_url: null, command_id: 'cmd-1',
            command_status: 'voided', failure_kind: null, next_attempt_at: null, reason_code: 'GATE_NOT_APPROVED_OR_RESEALED',
          },
        }],
      },
      // 카디르 QA(2026-09-06, PR#3902) — 미끼 data.text를 실은 404. 본문에
      // data.text가 아예 없으면 res.ok 가드를 지워도(버그를 넣어도) 우연히
      // 빈 칸이 나와 이 테스트가 그 가드를 실제로는 안 잰다 — 실패 응답에도
      // 그럴싸한 값을 실어야 "res.ok를 본다"는 사실이 진짜로 pin된다.
      onCommentReplyGet: () => ({ status: 404, body: { data: { text: '지어낸 답변' }, detail: 'not found' } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const resubmitBtn = container.querySelector('[data-testid="comments-item-reply-resubmit-button"]') as HTMLButtonElement;
    await act(async () => { resubmitBtn.click(); });
    await flush();

    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    expect(textarea.value).toBe('');
    expect(document.querySelector('[data-testid="comments-reply-prefill-fetch-failed"]')?.textContent)
      .toBe(koMessages.content.commentsReplyPrefillFetchFailed);
  });

  it('일반 「답변」(새로 시작) — 빈 칸이지만 후속⑨ 줄은 안 뜬다(원래 빈 칸이지 불러오다 실패한 게 아니다)', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          reply: null,
        }],
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const replyBtn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    await act(async () => { replyBtn.click(); });
    await flush();

    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    expect(textarea.value).toBe('');
    expect(document.querySelector('[data-testid="comments-reply-prefill-fetch-failed"]')).toBeNull();
  });

  // story #3596(AC2·AC7·AC11, 유나 지적·PO 決 2026-09-07) — 「이어서 답변」 직행도
  // 목록 GET 스냅샷(open_reply_draft.text)을 그대로 안 믿고 열 때 단건 GET
  // 1회로 다시 확인한다(다른 탭/에이전트가 그 사이 고쳤을 수 있어 옛 텍스트로
  // 상신하면 새 편집을 덮어쓴다 — 409 가드는 "둘 생김"만 막지 "덮어씀"은
  // 못 막는다). 뮤테이션(직행 GET을 지우고 스냅샷을 바로 쓰면, 이 테스트가
  // 스냅샷 '옛 답변'이 아니라 실측 '실제 최신 답변'을 기대해 RED가 나야 한다).
  it('「이어서 답변」 클릭 — 목록 스냅샷이 아니라 단건 GET으로 다시 가져온 원문이 채워진다', async () => {
    let draftCreateCalled = false;
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          open_reply_draft: { id: 'draft-1', status: 'draft', text: '목록이 실어 준 옛 스냅샷' },
          sent_replies_count: 0,
        }],
      },
      onCommentReplyDraft: () => { draftCreateCalled = true; return { status: 201, body: {} }; },
      onCommentReplyGet: () => ({
        status: 200,
        body: { id: 'draft-1', comment_id: 'c1', text: '실제 최신 답변(단건 GET)', status: 'draft', gate_id: null, external_reply_id: null, external_reply_url: null, last_error: null, target_comment_state: null },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const continueBtn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    expect(continueBtn.textContent).toBe(koMessages.content.commentsReplyContinueCta);
    await act(async () => { continueBtn.click(); });
    await flush();

    expect(draftCreateCalled).toBe(false);
    expect(document.body.textContent).toContain('실제 최신 답변(단건 GET)');
    expect(document.body.textContent).not.toContain('목록이 실어 준 옛 스냅샷');
    expect(document.querySelector('[data-testid="comments-reply-draft-prefill-fetch-failed"]')).toBeNull();
    expect(document.querySelector('[data-testid="comments-reply-submit-button"]')).not.toBeNull();
  });

  it('「이어서 답변」인데 단건 GET이 실패하면 commentsReplyDraftPrefillFetchFailed로 안전 폴백하되 상신 버튼은 그대로 있다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          open_reply_draft: { id: 'draft-1', status: 'draft', text: '목록이 실어 준 옛 스냅샷' },
          sent_replies_count: 0,
        }],
      },
      onCommentReplyGet: () => ({ status: 404, body: { data: null, error: { code: 'COMMENT_REPLY_NOT_FOUND', message: 'not found' }, meta: null } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const continueBtn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    await act(async () => { continueBtn.click(); });
    await flush();

    expect(document.querySelector('[data-testid="comments-reply-draft-prefill-fetch-failed"]')?.textContent)
      .toBe(koMessages.content.commentsReplyDraftPrefillFetchFailed);
    expect(document.querySelector('[data-testid="comments-reply-submit-button"]')).not.toBeNull();
  });

  // story #3596(페드루 PO 追加 2026-09-07) — 레이스: 목록은 초안이 없다고 봤지만
  // (일반 「답변」로 빈 create 폼을 연 채) 다른 세션이 먼저 초안을 만들어 create가
  // 409+existing_reply_id로 막힌다. 재시도로 우회하지 않고 그 초안 id로 단건
  // GET(AC11 재사용)해 이어간다.
  it('일반 「답변」 임시저장이 409+existing_reply_id로 막히면 그 초안 원문을 단건 GET으로 채워 이어간다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
      onCommentReplyDraft: () => ({
        status: 409,
        body: { data: null, error: { code: 'COMMENT_REPLY_DRAFT_ALREADY_OPEN', message: '안 보낸 초안이 이미 있습니다.', existing_reply_id: 'reply-race' }, meta: null },
      }),
      onCommentReplyGet: () => ({
        status: 200,
        body: { id: 'reply-race', comment_id: 'c1', text: '레이스로 먼저 생긴 초안', status: 'draft', gate_id: null, external_reply_id: null, external_reply_url: null, last_error: null, target_comment_state: null },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const replyBtn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    expect(replyBtn.textContent).toBe(koMessages.content.commentsReplyCta);
    await act(async () => { replyBtn.click(); });
    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(textarea, '내가 막 쓰던 것'); textarea.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (document.querySelector('[data-testid="comments-reply-draft-button"]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();

    expect(document.querySelector('[data-testid="comments-reply-error"]')).toBeNull();
    expect(document.body.textContent).toContain('레이스로 먼저 생긴 초안');
    expect(document.querySelector('[data-testid="comments-reply-submit-button"]')).not.toBeNull();
  });

  // story #3615 CHANGES(유나 재판정 2026-09-07) — handleCreateReplyDraft의 errorMessage가
  // extractBackendErrorMessage(user_message 계약)를 거치지 않고 error.message를 직접
  // 읽던 것을 고쳤다. user_message가 message와 다르면 user_message가 떠야 이 fix가
  // 실제로 작동한다는 것을 증명한다(existing_reply_id 없는 일반 실패 — 레이스 복구
  // 분기와 다른 코드 경로).
  it('일반 「답변」 임시저장 실패(existing_reply_id 없음)에서 user_message가 원문 message보다 우선한다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
      onCommentReplyDraft: () => ({
        status: 422,
        body: { data: null, error: { code: 'SOME_OTHER_CODE', message: '원문(진단용): field=x', user_message: '지금은 답변을 만들 수 없습니다.' }, meta: null },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const replyBtn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    await act(async () => { replyBtn.click(); });
    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(textarea, '내가 막 쓰던 것'); textarea.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (document.querySelector('[data-testid="comments-reply-draft-button"]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();

    expect(document.querySelector('[data-testid="comments-reply-error"]')?.textContent).toBe('지금은 답변을 만들 수 없습니다.');
  });

  // story #3615 CHANGES-2(페드루 재확認 2026-09-07) — 헬퍼가 null인(user_message 없고
  // allowlist 밖) 코드에서는 원문 message가 어떤 경우에도 사람 화면에 안 나가야 한다
  // (AC2). CHANGES-1 직후엔 헬퍼 뒤에 원문 폴백 셋(error.message 등)이 남아 있어 이
  // 갈래가 여전히 원문을 보였다 — 이 테스트가 그 회귀를 잡는다.
  it('일반 「답변」 임시저장 실패에서 user_message/allowlist 둘 다 없으면 generic만 뜨고 원문은 0', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
      onCommentReplyDraft: () => ({
        status: 422,
        body: { data: null, error: { code: 'SOME_OTHER_CODE', message: '원문(진단용): internal_id=abc123' }, meta: null },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const replyBtn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    await act(async () => { replyBtn.click(); });
    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(textarea, '내가 막 쓰던 것'); textarea.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (document.querySelector('[data-testid="comments-reply-draft-button"]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();

    const errorText = document.querySelector('[data-testid="comments-reply-error"]')?.textContent;
    expect(errorText).toBe(koMessages.content.commentsActionErrorGeneric);
    expect(errorText).not.toContain('원문');
    expect(errorText).not.toContain('internal_id');
  });

  it('「답변」 상신 409(대상 삭제) — 서버 문구가 그대로 뜬다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: 'x', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
      onCommentReplySubmit: () => ({ status: 409, body: { detail: { code: 'COMMENT_REPLY_TARGET_DELETED', message: '답변 대상 댓글이 삭제되어 상신할 수 없습니다.' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(textarea, 'x'); textarea.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (document.querySelector('[data-testid="comments-reply-draft-button"]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();
    await act(async () => { (document.querySelector('[data-testid="comments-reply-submit-button"]') as HTMLButtonElement).click(); });
    await flush();
    expect(document.querySelector('[data-testid="comments-reply-error"]')?.textContent).toBe('답변 대상 댓글이 삭제되어 상신할 수 없습니다.');
  });

  // story #3601(디디 전수 표 2026-09-07) — 실 BE 봉투({error:{message}})로도 서버
  // 문구가 그대로 보인다.
  it('「답변」 상신 409 — 실 봉투({error:{message}})로도 서버 문구가 그대로 뜬다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{ id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: 'x', external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null }],
      },
      onCommentReplySubmit: () => ({ status: 409, body: { data: null, error: { code: 'COMMENT_REPLY_TARGET_DELETED', message: '답변 대상 댓글이 삭제되어 상신할 수 없습니다.' }, meta: null } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-item-reply"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    const textarea = document.querySelector('#comments-reply-text') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(textarea, 'x'); textarea.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { (document.querySelector('[data-testid="comments-reply-draft-button"]') as HTMLButtonElement).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); });
    await flush();
    await act(async () => { (document.querySelector('[data-testid="comments-reply-submit-button"]') as HTMLButtonElement).click(); });
    await flush();
    expect(document.querySelector('[data-testid="comments-reply-error"]')?.textContent).toBe('답변 대상 댓글이 삭제되어 상신할 수 없습니다.');
  });

  // story #3601(디디 전수 표 2026-09-07·페드루 PO 정정) — handleRetryReply
  // (dead_letter 「다시 보내기」)의 실제 유일한 실패는 command_service.py::
  // retry_dead_letter_command가 None을 반환하는 404뿐이다(command_id 불일치/이미
  // 처리됨 둘 다 존재 비노출로 같은 404, PO 決 AC5) — 전역 핸들러가 그 plain-string
  // detail을 `error:{code:"NOT_FOUND", message:"..."}`으로 감싼다. `NOT_FOUND`는
  // 앱 전체 미지정 404가 공유하는 제네릭 라벨이라(다른 자리는 uuid를 담기도 함)
  // HUMAN_SAFE_ERROR_MESSAGE_CODES에 못 올린다 — 이 code일 땐 항상 제네릭으로
  // 떨어지는 게 맞다(이전 버전은 code 없이 message만 봐 이 실 BE 문장도 우연히
  // 통과시켰다 — 안전 쪽으로 조인 결과지 회귀 아님).
  // story #4266 — 발행 재시도 확인 창들과 같은 공용 규칙으로: 404(재시도 대상 아님)는 제네릭 대신 목록을 다시 읽고 유나 문장(서버 원문 0은 그대로).
  it('「다시 보내기」(dead_letter) 실패 — 404(재시도 대상 아님)는 목록을 다시 읽고 유나 문장 · 서버 원문 0', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          reply: {
            id: 'reply-1', status: 'failed', external_reply_url: null, command_id: 'cmd-1',
            command_status: 'dead_letter', failure_kind: 'needs_check', next_attempt_at: null, reason_code: null,
          },
        }],
      },
      // 그 사이 명령이 다른 길로 끝났다 — 전제가 바뀌어 voided(서버: 지금 재시도 불가 · 답변은 여전히 실패라 줄이 보인다).
      commentsAfterReplyRetry: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          reply: {
            id: 'reply-1', status: 'failed', external_reply_url: null, command_id: 'cmd-1',
            command_status: 'voided', failure_kind: null, next_attempt_at: null, reason_code: 'CONTENT_CHANGED',
          },
        }],
      },
      onCommentReplyRetry: () => ({ status: 404, body: { data: null, error: { code: 'NOT_FOUND', message: 'command를 찾을 수 없거나 재시도 대상이 아닙니다' }, meta: null } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const retryBtn = container.querySelector('[data-testid="comments-item-reply-retry-button"]') as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();
    await act(async () => { retryBtn.click(); });
    await flush();
    // story #4290 — 다시 읽은 답변이 더 이상 다시 시도할 멈춤이 아니면(여기선 voided) 그 줄이 새 상태를 말한다 — 낡은 «다시 시도» 버튼 ·
    // «지금은 다시 시도할 수 없어요» 오류 줄은 남지 않는다(다시 시도 가능한 새 멈춤이면 아래 #4290 테스트의 문장).
    expect(container.querySelector('[data-testid="comments-item-reply-retry-error"]')).toBeNull();
    expect(container.querySelector('[data-testid="comments-item-reply-retry-button"]')).toBeNull();
    expect(document.body.textContent).not.toContain('재시도 대상이 아닙니다');
    const commentGets = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .filter(([u, i]) => String(u).includes('/comments') && !String(u).endsWith('/refresh') && !(i as RequestInit | undefined)?.method).length;
    expect(commentGets).toBeGreaterThanOrEqual(2); // 첫 로드 + 404 뒤 다시 읽기
  });

  // story #4290(유나 03:29Z) — 404 뒤 다시 읽은 답변 명령이 다시 시도 가능한 새 멈춤(서버 command_retryable=true)이면 «그 사이 다시
  // 시도됐고…» · 글 상세와 같은 키. 뮤테이션: withReload가 다시 읽은 판정을 무시하면 «지금은 다시 시도할 수 없어요»로 RED.
  // story #4290 AC2 — 답변 «다시 보내기» 버튼도 서버 판정(command_retryable)만 본다. 뮤테이션: comments-section이 command_id만 보고
  // 버튼을 켜면 RED.
  it('⭐#4290 AC2 — 서버가 다시 시도 불가라고 한 실패 답변엔 «다시 보내기» 버튼이 없다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          reply: {
            id: 'reply-1', status: 'failed', external_reply_url: null, command_id: 'cmd-1',
            command_status: 'dead_letter', failure_kind: 'needs_check', next_attempt_at: null, reason_code: null,
            command_retryable: false,
          },
        }],
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-item-reply-retry-button"]') as HTMLButtonElement | null;
    expect(btn === null || btn.disabled).toBe(true);
  });

  it('⭐#4290 — 「다시 보내기」 404 + 다시 읽은 답변이 새 멈춤 → «그 사이 다시 시도됐고…» · 버튼 켜짐', async () => {
    const stopped = {
      last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
      comments: [{
        id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
        external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
        reply: {
          id: 'reply-1', status: 'failed', external_reply_url: null, command_id: 'cmd-1',
          command_status: 'dead_letter', failure_kind: 'needs_check', next_attempt_at: null, reason_code: null,
        },
      }],
    };
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: stopped,
      onCommentReplyRetry: () => ({ status: 404, body: { data: null, error: { code: 'NOT_FOUND', message: 'x' }, meta: null } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="comments-item-reply-retry-button"]') as HTMLButtonElement).click(); });
    await flush();
    expect(container.querySelector('[data-testid="comments-item-reply-retry-error"]')?.textContent)
      .toBe(koMessages.content.publicationRetryStoppedAgainReloaded);
    expect(container.querySelector('[data-testid="comments-item-reply-retry-button"]')).not.toBeNull();
  });

  // 까디르 codex 4634 P2 — 목록 다시 읽기가 실패하면 목록은 그대로(오류 면으로 안 바꿈) · «다시 불러왔어요» 대신 «불러오지 못했어요».
  it('⭐#4634 — 「다시 보내기」 404 + 목록 다시 읽기 실패 → 목록 그대로 · 두 문장 · «다시 불러왔어요» 0', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: {
        last_collected_at: '2026-09-05T10:00:00Z', active_count: 1, deleted_count: 0,
        comments: [{
          id: 'c1', external_comment_id: 'ext-1', author_display_name: '홍길동', text: '언제 되나요?',
          external_created_at: null, captured_at: '2026-09-05T10:00:00Z', deleted_at: null,
          reply: {
            id: 'reply-1', status: 'failed', external_reply_url: null, command_id: 'cmd-1',
            command_status: 'dead_letter', failure_kind: 'needs_check', next_attempt_at: null, reason_code: null,
          },
        }],
      },
      onCommentReplyRetry: () => ({ status: 404, body: { data: null, error: { code: 'NOT_FOUND', message: 'command를 찾을 수 없거나 재시도 대상이 아닙니다' }, meta: null } }),
    });
    const base = globalThis.fetch as unknown as (u: RequestInfo | URL, i?: RequestInit) => Promise<unknown>;
    let retried = false;
    vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
      if (String(u).endsWith('/retry') && i?.method === 'POST') { retried = true; return base(u, i); }
      if (retried && String(u).endsWith('/comments') && !i?.method) return { ok: false, status: 500, json: async () => ({}) };
      return base(u, i);
    }));
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const retryBtn = container.querySelector('[data-testid="comments-item-reply-retry-button"]') as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();
    await act(async () => { retryBtn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="comments-item-reply-retry-error"]')?.textContent)
      .toBe(`${koMessages.content.publicationRetryNotRetryable} ${koMessages.content.publicationRetryReloadFailed}`);
    expect(container.textContent).not.toContain(koMessages.content.publicationRetryNotRetryableReloaded);
    expect(container.textContent).toContain('언제 되나요?'); // 목록 그대로(오류 면으로 안 바뀜)
  });

  // story #3517(BE #3865 조각①) — 수동 재수집. 429/422/403 문장을 서버 응답 그대로
  // 보인다(재해석·재작성 0).
  it('재수집 성공 — 목록을 다시 불러온다(POST 뒤 GET 재조회)', async () => {
    let getCallCount = 0;
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 },
      onCommentsRefresh: () => { getCallCount += 1; return { status: 200, body: { fetched: 1, deleted: 0, captured_at: '2026-09-05T12:00:00Z' } }; },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-refresh-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(getCallCount).toBe(1);
    expect(container.querySelector('[data-testid="comments-refresh-error"]')).toBeNull();
  });

  // story #3517(유나 §22-10③) — 429는 버튼 비활성+버튼 밖 「{N}초 뒤에…」(Retry-After
  // 헤더를 그대로 읽는다, 지어내지 않는다).
  it('재수집 429 COMMENT_REFRESH_RATE_LIMITED — 버튼 비활성+Retry-After 초 문구', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 },
      onCommentsRefresh: () => ({
        status: 429, headers: { 'Retry-After': '60' },
        body: { detail: { code: 'COMMENT_REFRESH_RATE_LIMITED', message: '잠시 후 다시 시도해 주세요' } },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-refresh-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(btn.disabled).toBe(true);
    // story #3517 조각②-b(유나 16회차 보강) — 60초 이상은 분 단위로 올림 표시.
    expect(container.querySelector('[data-testid="comments-refresh-rate-limited"]')?.textContent).toBe('1분 뒤에 다시 시도할 수 있어요.');
  });

  it('재수집 429, Retry-After 헤더 없음 — 초를 지어내지 않고 "잠시 뒤"', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 },
      onCommentsRefresh: () => ({ status: 429, body: { detail: { code: 'COMMENT_REFRESH_RATE_LIMITED', message: 'x' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-refresh-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="comments-refresh-rate-limited"]')?.textContent).toBe('잠시 뒤에 다시 시도할 수 있어요.');
  });

  // story #3517(유나 §22-10③) — 422 unsupported는 버튼 자체가 사라진다(네 번째 얼굴).
  it('재수집 422 COMMENT_COLLECTION_UNSUPPORTED — 버튼이 사라지고 지원 안 함 문구만', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 },
      onCommentsRefresh: () => ({ status: 422, body: { detail: { code: 'COMMENT_COLLECTION_UNSUPPORTED', message: '이 채널은 댓글 수집을 지원하지 않습니다' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-refresh-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="comments-refresh-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="comments-refresh-unsupported"]')?.textContent).toBe('이 채널은 댓글을 지원하지 않아요.');
  });

  it('재수집 403 COMMENT_REFRESH_HUMAN_ONLY — 서버 문구를 그대로 보인다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 },
      onCommentsRefresh: () => ({ status: 403, body: { detail: { code: 'COMMENT_REFRESH_HUMAN_ONLY', message: '사람만 다시 수집할 수 있습니다' } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-refresh-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="comments-refresh-error"]')?.textContent).toBe('사람만 다시 수집할 수 있습니다');
  });

  // story #3601(유나 Design CHANGES, 페드루 PO 정정 2026-09-07) — 이전 표본
  // (`CHANNEL_FETCH_FAILED`)은 BE에 실재하지 않는 가상 code였고, 예전엔
  // `?? body?.message`(우리 봉투에 없는 죽은 폴백)로 우연히 그 문구가 통과했다.
  // 실제 502 원인(CHANNEL_PUBLISH_PROVIDER_ERROR 등)의 message는 provider raw
  // exception repr이라 사람에게 그대로 보이면 안 된다 — allowlist에 없는 코드는
  // 제네릭으로 떨어져야 한다(이 테스트가 그 방향을 고정).
  it('재수집 502(CHANNEL_PUBLISH_PROVIDER_ERROR, allowlist 밖) — raw provider 메시지 대신 제네릭', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 },
      onCommentsRefresh: () => ({
        status: 502,
        body: { data: null, error: { code: 'CHANNEL_PUBLISH_PROVIDER_ERROR', message: "ThreadsPublishError(status_code=502, body='<html>Bad Gateway</html>')" }, meta: null },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-refresh-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="comments-refresh-error"]')?.textContent).toBe(koMessages.content.commentsRefreshErrorGeneric);
    expect(document.body.textContent).not.toContain('ThreadsPublishError');
  });

  // story #3601(디디 전수 표 2026-09-07) — 실 BE 봉투({data:null,error:{...},meta:null},
  // BE 전역 http_exception_handler 그대로)로 COMMENT_COLLECTION_UNSUPPORTED가 실제로
  // 선다. 위 테스트(3913행)는 `.detail` 모양이라 늘 폴백을 통했었다 — 이 테스트가 실
  // 봉투 회귀를 고정한다.
  it('재수집 422 COMMENT_COLLECTION_UNSUPPORTED — 실 봉투({error:{code,message}})로도 그 얼굴이 선다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 },
      onCommentsRefresh: () => ({
        status: 422,
        body: { data: null, error: { code: 'COMMENT_COLLECTION_UNSUPPORTED', message: '이 채널은 댓글 수집을 지원하지 않습니다' }, meta: null },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-refresh-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="comments-refresh-button"]')).toBeNull();
    expect(container.querySelector('[data-testid="comments-refresh-unsupported"]')?.textContent).toBe('이 채널은 댓글을 지원하지 않아요.');
  });

  it('재수집 403 — 실 봉투({error:{message}})로도 서버 문구가 그대로 보인다', async () => {
    stubFetch({
      draftDetail: PUBLISHED_DRAFT,
      commentsResponse: { last_collected_at: null, comments: [], active_count: 0, deleted_count: 0 },
      onCommentsRefresh: () => ({
        status: 403,
        body: { data: null, error: { code: 'COMMENT_REFRESH_HUMAN_ONLY', message: '사람만 다시 수집할 수 있습니다' }, meta: null },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const btn = container.querySelector('[data-testid="comments-refresh-button"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    await flush();
    expect(container.querySelector('[data-testid="comments-refresh-error"]')?.textContent).toBe('사람만 다시 수집할 수 있습니다');
  });
});

describe('ChannelPostEditPage — 생성 비용 한도(story #3500, doc a0da40c9 §19 — BE #3498 미착지, 계약 fixture)', () => {
  function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('예상 비용을 입력하지 않으면 submit body에 estimated_cost_minor가 없다', async () => {
    let submittedBody: unknown = null;
    stubFetch({ onSubmit: (body) => { submittedBody = body; return { status: 200, body: { gate_id: 'g1', version_id: 'v1', content_sha256: 'h1', status: 'pending' } }; } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    expect((submittedBody as { estimated_cost_minor?: number } | null)?.estimated_cost_minor).toBeUndefined();
  });

  it('예상 비용을 입력하면 submit body에 정수로 실린다', async () => {
    let submittedBody: unknown = null;
    stubFetch({
      onSubmit: (body) => { submittedBody = body; return { status: 200, body: { gate_id: 'g1', version_id: 'v1', content_sha256: 'h1', status: 'pending' } }; },
      // PO REQUIRED②(2026-09-05) — 입력은 generationBudgetUsable(ok && limit/currency/
      // remaining 전부 non-null)일 때만 그려진다. 이 mock이 없으면 입력 자체가 안
      // 그려져 setInputValue가 null에 걸린다(§19-1의 "통화 모르면 입력 안 받는다"
      // 규율이 테스트에도 그대로 적용된 것 — mock 갱신이지 회귀가 아니다).
      genBudgetOk: { limit_minor: 500000, spent_minor: 0, remaining_minor: 500000, currency: 'KRW', period: 'month' },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const costInput = container.querySelector('[data-testid="channel-post-estimated-cost-input"]') as HTMLInputElement;
    await act(async () => { setInputValue(costInput, '5000'); });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    expect((submittedBody as { estimated_cost_minor?: number } | null)?.estimated_cost_minor).toBe(5000);
  });

  it('⭐예상 비용(USD, exponent 2) — 큰단위×100이 분단위로 실린다(§19-1 회귀 방지)', async () => {
    let submittedBody: unknown = null;
    stubFetch({
      onSubmit: (body) => { submittedBody = body; return { status: 200, body: { gate_id: 'g1', version_id: 'v1', content_sha256: 'h1', status: 'pending' } }; },
      genBudgetOk: { limit_minor: 100000, spent_minor: 0, remaining_minor: 100000, currency: 'USD', period: 'month' },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const costInput = container.querySelector('[data-testid="channel-post-estimated-cost-input"]') as HTMLInputElement;
    // 큰단위로 "5"(=$5) 입력 — exponent 변환을 빼먹으면 500이 아닌 5가 그대로 실린다.
    await act(async () => { setInputValue(costInput, '5'); });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    expect((submittedBody as { estimated_cost_minor?: number } | null)?.estimated_cost_minor).toBe(500);
  });

  it('⭐#4336 조건 2 — 워커가 남긴 오류 본문(command_failure_detail)이면 즉시 발행 422와 같은 예산 배너(4값)가 선다', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        command_status: 'blocked_unapproved', command_reason_code: 'GENERATION_BUDGET_EXCEEDED',
        command_failure_detail: { code: 'GENERATION_BUDGET_EXCEEDED', limit_minor: 100000, spent_minor: 90000, estimated_cost_minor: 20000, remaining_minor: 10000 },
      },
      genBudgetOk: { limit_minor: 100000, spent_minor: 90000, remaining_minor: 10000, currency: 'KRW', period: 'month' },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const banner = container.querySelector('[data-testid="generation-budget-exceeded-banner"]');
    expect(banner?.textContent).toContain(koMessages.content.generationBudgetExceededFact);
    expect(container.querySelector('[data-testid="generation-budget-exceeded-limit"]')?.textContent).toBe('100,000원');
    expect(container.querySelector('[data-testid="generation-budget-exceeded-remaining"]')?.textContent).toBe('10,000원');
  });

  // story #4336(PO P2) — 워커가 남긴 본문은 **종류 전수**(봉인 · 승인 · 일시 중지 · 연결 · 재승인 · 메타데이터 · 이어쓰기 · 초안 없음)가
  // 같은 본문을 즉시 발행 4xx로 받았을 때와 글자까지 같은 줄(이유 + 외부 영향)을 그린다. 입력 검사 부류는 «안 나감».
  // 뮤테이션: 저장본 효과를 끄면 저장본 쪽이 비어 RED · 새 코드 표를 빼면 이어쓰기 · 초안 없음이 «나갔는지 모름»으로 RED.
  const P2_BODIES: Array<[number, Record<string, unknown>, 'not_sent' | 'unknown']> = [
    [409, { code: 'SITE_POST_SEAL_MISSING', message: 'seal missing' }, 'not_sent'],
    [409, { code: 'SITE_POST_REAPPROVAL_REQUIRED', message: 'content changed' }, 'not_sent'],
    [403, { code: 'EXTERNAL_PUBLISH_APPROVAL_REQUIRED', message: 'approval required' }, 'not_sent'],
    [423, { code: 'EXTERNAL_PUBLISH_PAUSED', message: 'EXTERNAL_PUBLISH_PAUSED' }, 'not_sent'],
    [409, { code: 'CHANNEL_CONNECTION_NOT_ACTIVE', message: 'inactive' }, 'not_sent'],
    [422, { code: 'YOUTUBE_METADATA_INVALID', message: 'YouTube 제목·태그·카테고리·공개 범위 값을 확인해 주세요.', field: 'title', reason: 'empty' }, 'not_sent'],
    [422, { code: 'CHANNEL_THREAD_UNSUPPORTED', message: '이 채널은 이어쓰기를 지원하지 않아요.', channel: 'threads' }, 'not_sent'],
    [422, { code: 'CHANNEL_THREAD_SEGMENT_LIMIT_EXCEEDED', message: '이 채널은 이어쓰기를 최대 10건까지 지원해요.', max_segments: 10, current_count: 11 }, 'not_sent'],
    [422, { code: 'CHANNEL_THREAD_SEGMENT_TOO_LONG', message: '2번째 이어쓰기가 280자 한도를 넘어요(지금 300자).', segment_number: 2, max_length: 280, current_length: 300 }, 'not_sent'],
    [404, { code: 'CHANNEL_POST_DRAFT_NOT_FOUND', message: 'draft missing' }, 'not_sent'],
  ];
  it.each(P2_BODIES)('⭐#4336 P2 — 저장본 %#(%s) = 즉시 발행 4xx와 같은 줄', async (status, body, impact) => {
    const readLine = () => ({
      reason: container.querySelector('[data-testid="channel-post-publish-error-reason"]')?.textContent ?? null,
      impact: container.querySelector('[data-testid="channel-post-publish-external-impact"]')?.textContent ?? null,
    });
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        command_status: 'dead_letter', failure_kind: 'not_sent', command_reason_code: String(body.code),
        command_failure_detail: body,
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const fromStored = readLine();

    await act(async () => { root.unmount(); });
    root = createRoot(container);
    stubFetch({
      draftDetail: { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
      onPublish: () => ({ status, body: { detail: body } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).click(); });
    await flush();
    const fromRequest = readLine();

    expect(fromStored.reason).toBeTruthy();
    expect(fromStored).toEqual(fromRequest);
    expect(fromStored.impact).toBe(impact === 'not_sent'
      ? koMessages.content.channelPostsExternalImpactNotSent : koMessages.content.channelPostsExternalImpactUnknown);
    if (String(body.code).startsWith('CHANNEL_THREAD_') || body.code === 'YOUTUBE_METADATA_INVALID') expect(fromStored.reason).toBe(body.message);
    if (body.code === 'CHANNEL_POST_DRAFT_NOT_FOUND') expect(fromStored.reason).toBe(koMessages.content.editNotFound);
  });

  it('⭐#4336 조건 2 — 워커가 남긴 글자 수 초과 본문도 422와 같은 보간 문장', async () => {
    stubFetch({
      draftDetail: {
        gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
        command_status: 'dead_letter', failure_kind: 'needs_check', command_reason_code: 'CHANNEL_TEXT_TOO_LONG',
        command_failure_detail: { code: 'CHANNEL_TEXT_TOO_LONG', message: 'too long', max_length: 500, current_length: 517 },
      },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.textContent).toContain(
      koMessages.content.channelPostsTextTooLong.replace('{max}', '500').replace('{current}', '517'),
    );
  });

  it('⭐422 GENERATION_BUDGET_EXCEEDED — 전역 배너에 4값이 보간되고 입력값은 지워지지 않는다', async () => {
    stubFetch({
      onSubmit: () => ({
        status: 422,
        body: { error: { code: 'GENERATION_BUDGET_EXCEEDED', limit_minor: 100000, spent_minor: 90000, estimated_cost_minor: 20000, remaining_minor: 10000 } },
      }),
      genBudgetOk: { limit_minor: 100000, spent_minor: 90000, remaining_minor: 10000, currency: 'KRW', period: 'month' },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const costInput = container.querySelector('[data-testid="channel-post-estimated-cost-input"]') as HTMLInputElement;
    await act(async () => { setInputValue(costInput, '20000'); });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    // doc a0da40c9 §19-8 — 구조화 배너(사실 문장→4값 두 칸 목록→행동 문장), §19-1
    // 콤마 포맷.
    const banner = container.querySelector('[data-testid="generation-budget-exceeded-banner"]');
    expect(banner?.textContent).toContain(koMessages.content.generationBudgetExceededFact);
    expect(container.querySelector('[data-testid="generation-budget-exceeded-limit"]')?.textContent).toBe('100,000원');
    expect(container.querySelector('[data-testid="generation-budget-exceeded-spent"]')?.textContent).toBe('90,000원');
    expect(container.querySelector('[data-testid="generation-budget-exceeded-estimated"]')?.textContent).toBe('20,000원');
    expect(container.querySelector('[data-testid="generation-budget-exceeded-remaining"]')?.textContent).toBe('10,000원');
    expect(banner?.textContent).toContain(koMessages.content.generationBudgetExceededAction);
    // 입력값이 안 지워진다(서버 오류 시 재입력 안 해도 되게, ScheduleAtDialog 관례와 동형).
    expect(costInput.value).toBe('20000');
  });

  // story #3808(배포 81 라이브 회차 적기·페드루 PO 決定 2026-09-12 15:54Z) — BE가
  // 음수 remaining_minor를 낼 수 있다(한도를 이미 쓴 지출보다 낮게 내린 경우). 422
  // 배너도 편집기 지표와 같은 클래스라 "남음 -400원"이 아니라 "남음 0원 · 한도
  // 초과 400원"으로 조립돼야 한다.
  it('⭐422 GENERATION_BUDGET_EXCEEDED — remaining_minor 음수 — 배너가 "남음 0원 · 한도 초과 N원"으로 조립', async () => {
    stubFetch({
      onSubmit: () => ({
        status: 422,
        body: { error: { code: 'GENERATION_BUDGET_EXCEEDED', limit_minor: 300, spent_minor: 10300, estimated_cost_minor: 20000, remaining_minor: -10000 } },
      }),
      genBudgetOk: { limit_minor: 300, spent_minor: 10300, remaining_minor: -10000, currency: 'KRW', period: 'month' },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const submitBtn = container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); });
    await flush();

    const remaining = container.querySelector('[data-testid="generation-budget-exceeded-remaining"]')?.textContent;
    expect(remaining).toBe('0원 · 한도 초과 10,000원');
    expect(remaining).not.toContain('-10,000');
  });

  it('정책 미설정(limit_minor=null)이면 잔량 표시가 아무것도 안 그린다', async () => {
    stubFetch({ genBudgetOk: { limit_minor: null, spent_minor: 0, remaining_minor: null, currency: null, period: 'month' } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="generation-budget-remaining-compact"]')).toBeNull();
  });

  it('잔량 조회 실패해도 저장·상신 버튼은 막히지 않는다(§3-2 "모른다≠0")', async () => {
    stubFetch({ genBudgetOk: false });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="generation-budget-failed"]')).not.toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  // story #3808(Phase3·3-3 PR5a, 페드루 PO 確定 2026-09-12) — X 종량 API 지출 잔량 표시.
  describe('ApiUsageBudgetIndicator(story #3808 PR5a) — x/x_sandbox 채널에서만', () => {
    it('threads 채널 draft에서는 렌더도 fetch도 안 한다(불필요한 왕복 자체를 안 냄)', async () => {
      stubFetch({ apiUsageBudgetOk: { limit_minor: 100000, spent_minor: 0, remaining_minor: 100000, currency: 'KRW', period: 'month' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="api-usage-budget-remaining-compact"]')).toBeNull();
      const fetchMock = globalThis.fetch as unknown as { mock: { calls: unknown[][] } };
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api-usage-budget'))).toBe(false);
    });

    it('x_sandbox 채널 draft에서는 렌더한다(남음 표시)', async () => {
      stubFetch({
        draftDetail: { channel: 'x_sandbox' },
        apiUsageBudgetOk: { limit_minor: 100000, spent_minor: 20000, remaining_minor: 80000, currency: 'KRW', period: 'month' },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="api-usage-budget-remaining-compact"]')?.textContent).toBe('X 비용 남음 80,000원');
    });

    it('정책 미설정(limit_minor=null)이면 아무것도 안 그린다', async () => {
      stubFetch({ draftDetail: { channel: 'x' }, apiUsageBudgetOk: { limit_minor: null, spent_minor: 0, remaining_minor: null, currency: null, period: 'month' } });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="api-usage-budget-remaining-compact"]')).toBeNull();
    });

    it('조회 실패해도 저장·상신 버튼은 막히지 않는다(genBudget과 동형 규율)', async () => {
      stubFetch({ draftDetail: { channel: 'x' }, apiUsageBudgetOk: false });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      expect(container.querySelector('[data-testid="api-usage-budget-failed"]')).not.toBeNull();
      expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
    });

    // story #3808(배포 81 라이브 회차 적기·페드루 PO 決定 2026-09-12 15:54Z) — X 축
    // 422 배너에도 같은 클래스 결함(remaining_minor 음수 → "X 비용 남음 -N원").
    // 여태 이 배너의 422 테스트 자체가 없었다(신규 커버). X 단가는 서버가 실제
    // 발행 순간에 계산해(handlePublish에서만 이 코드를 처리 — 상신handleSubmit
    // ForApproval엔 이 분기가 없다, 서버 비용 계산 축이 다르다) 발행 버튼으로
    // 트리거한다(상신 버튼 아님).
    it('⭐발행 422 API_USAGE_BUDGET_EXCEEDED — remaining_minor 음수 — 배너가 "X 비용 남음 0원 · 한도 초과 N원"으로 조립', async () => {
      stubFetch({
        draftDetail: { channel: 'x', gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' },
        apiUsageBudgetOk: { limit_minor: 300, spent_minor: 10300, remaining_minor: -10000, currency: 'KRW', period: 'month' },
        onPublish: () => ({
          status: 422,
          body: { error: { code: 'API_USAGE_BUDGET_EXCEEDED', limit_minor: 300, spent_minor: 10300, estimated_cost_minor: 20000, remaining_minor: -10000 } },
        }),
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      const publishBtn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
      await act(async () => { publishBtn.click(); });
      await flush();

      const banner = container.querySelector('[data-testid="api-usage-budget-exceeded-banner"]');
      expect(banner).not.toBeNull();
      const remaining = container.querySelector('[data-testid="api-usage-budget-exceeded-remaining"]')?.textContent;
      expect(remaining).toBe('0원 · 한도 초과 10,000원');
      expect(remaining).not.toContain('-10,000');
    });
  });
});

// story #3556(§17-23, 페드루 PO 確定 2026-09-06) — 릴스 영상 슬롯. BE additive
// (video_* 6종·video_url)이 develop에 아직 없어(#3559 착지 뒤 rebase 예정) 이
// 스위트는 계약값으로만 검증한다.
describe('ChannelPostEditPage — 릴스 영상 슬롯(story #3556)', () => {
  it('⭐videoMaxBytes<=0(기본값·미지원)이면 영상 슬롯 자체를 안 그린다(회귀 0)', async () => {
    stubFetch({});
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-video-attach"]')).toBeNull();
  });

  it('⭐규격 태그 — 코덱 표(중복 제거·선언 순서 유지)·이름 있는 비율(9:16)로 조립한다', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 90, videoMinSeconds: 3,
      videoAspectTarget: 0.5625, videoCodecs: ['avc1', 'h264', 'hvc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const tag = container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent;
    expect(tag).toBe('최대 100.0 MB · 3~90초 · 9:16 · H.264/HEVC');
  });

  // PR#3917 조건 1(유나 §17-23② 정정, 페드루 PO 確定 2026-09-06) — 조회를
  // toLowerCase()로(대문자 이중 키 불요) + 모르는 값은 원문 그대로(대문자화
  // 안 함, "vp09"가 "VP09"로 둔갑하지 않게).
  it('⭐코덱 표 — 대문자 입력도 조회되고(AVC1→H.264), 모르는 값은 원문 그대로(대문자화 안 함)', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 90, videoMinSeconds: 3,
      videoAspectTarget: 0.5625, videoCodecs: ['AVC1', 'hvc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent)
      .toBe('최대 100.0 MB · 3~90초 · 9:16 · H.264/HEVC');

    await act(async () => { root.unmount(); });
    root = createRoot(container);
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 90, videoMinSeconds: 3,
      videoAspectTarget: 0.5625, videoCodecs: ['vp09'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent)
      .toBe('최대 100.0 MB · 3~90초 · 9:16 · vp09');
  });

  it('규격 태그 — 표에 없는 비율은 §17-16④ 일반 표기(formatAspectBound)로 폴백한다(1.5 → 1.5:1)', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 90, videoMinSeconds: 3,
      videoAspectTarget: 1.5, videoCodecs: ['avc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const tag = container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent;
    expect(tag).toContain('1.5:1');
  });

  // story #3815 PR4 CHANGES(페드루 PO 決定 2026-09-12 15:17Z, 캡처 中 실측) — 비율
  // 제약 자체가 없으면(YouTube 등 aspectTarget=0) 예전엔 1/0=Infinity가 그대로
  // "1:Infinity"로 떴다(없는 것을 수로 그리는 결함) — 그 구간을 아예 생략한다.
  it('⭐비율 제약 없음(aspectTarget=0) — 「1:Infinity」 대신 그 구간 자체가 생략된다', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 90, videoMinSeconds: 3,
      videoAspectTarget: 0, videoCodecs: ['avc1', 'hvc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const tag = container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent;
    expect(tag).not.toContain('Infinity');
    expect(tag).toBe('최대 100.0 MB · 3~90초 · H.264/HEVC');
  });

  // story #3815 PR4 CHANGES(페드루 PO 決定 2026-09-12 15:17Z) — GB대 용량은
  // "2048.0 MB"가 아니라 "2 GB"(끝수 0 제거)로. MB 이하 표기는 회귀 0(위 테스트들
  // 그대로 "100.0 MB" 유지 확認됨).
  it('⭐GB대 용량(2GB) — "2048.0 MB" 아니라 "2 GB"(끝수 0 제거)', async () => {
    stubFetch({
      videoMaxBytes: 2 * 1024 * 1024 * 1024, videoMaxSeconds: 43200, videoMinSeconds: 1,
      videoAspectTarget: 0, videoCodecs: ['avc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const tag = container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent;
    expect(tag).toBe('최대 2 GB · 최대 12시간 · H.264');
  });

  // story #3815 PR4 CHANGES 3(페드루 PO 決定 2026-09-12 15:29Z) — 하한이 실
  // 제약 아니면(≤1초) 원시 초 대신 사람 단위. 경계 3599/3600 뮤테이션 대상.
  it('⭐길이 하한 없음(1초)·상한 60~3599초대 — 「분」 단위로 사람이 읽는 값', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 90, videoMinSeconds: 1,
      videoAspectTarget: 0.5625, videoCodecs: ['avc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const tag = container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent;
    expect(tag).toBe('최대 100.0 MB · 최대 1.5분 · 9:16 · H.264');
  });

  it('⭐경계 3599초 — 아직 「분」(시간 아님)', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 3599, videoMinSeconds: 1,
      videoAspectTarget: 0, videoCodecs: ['avc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const tag = container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent;
    expect(tag).toBe('최대 100.0 MB · 최대 60분 · H.264');
  });

  it('⭐경계 3600초 — 「시간」으로 넘어간다', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 3600, videoMinSeconds: 1,
      videoAspectTarget: 0, videoCodecs: ['avc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const tag = container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent;
    expect(tag).toBe('최대 100.0 MB · 최대 1시간 · H.264');
  });

  it('⭐길이 하한이 실 제약(3초)이면 사람 단위로 안 바꾸고 원시 초 범위 그대로(회귀 0)', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 90, videoMinSeconds: 3,
      videoAspectTarget: 0.5625, videoCodecs: ['avc1'],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const tag = container.querySelector('[data-testid="channel-post-video-spec-tag"]')?.textContent;
    expect(tag).toBe('최대 100.0 MB · 3~90초 · 9:16 · H.264');
  });

  it('⭐첨부 전 트리거 라벨은 「영상 선택」, 이미지 구역 라벨은 「이미지 첨부」(영상 없음)', async () => {
    stubFetch({ videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 1 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-video-attach-trigger"]')?.textContent).toBe('영상 선택');
    expect(container.querySelector('[data-testid="channel-post-image-attach"] span')?.textContent).toBe('이미지 첨부');
  });

  // story #4336 PR2(PO 05:22Z · 유나) — 영상 확정 작업을 10초 넘게 기다리면 같은 진행 줄에 «시간이 걸리고 있어요 — 창을 닫아도 계속 처리돼요».
  it('⭐영상 확인을 10초 넘게 기다리면 같은 줄에 «창을 닫아도 계속 처리돼요» · 10초 전엔 없음 · 끝나면 줄째 사라짐', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let release: () => void = () => {};
      const videoJobGate = new Promise<void>((resolve) => { release = resolve; });
      stubXhrForVideoUpload();
      stubFetch({ videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 1, videoJobGate });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();
      const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
      Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.mp4', { type: 'video/mp4' })] });
      const timerSpy = vi.spyOn(globalThis, 'setTimeout');
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
      await flush();
      // story #4336 PR2 ②(까디르 codex) — 영상 확정 요청은 자기 표 줄(channelVideoConfirm)의 브라우저 시한을 쓴다(이미지 40초 예산 아님).
      const timerDelays = timerSpy.mock.calls.map((call) => call[1]);
      timerSpy.mockRestore();
      expect(timerDelays).toContain(LONG_ROUTES.channelVideoConfirm.browserMs);
      expect(timerDelays).not.toContain(LONG_ROUTES.channelAssetConfirm.browserMs);
      const K = koMessages.content as Record<string, string>;
      const line = () => container.querySelector('[data-testid="channel-post-video-upload-progress"]')?.textContent ?? null;
      expect(line()).toBe(K.channelPostsImageConfirming);
      await act(async () => { vi.advanceTimersByTime(9_000); });
      expect(line()).toBe(K.channelPostsImageConfirming);
      await act(async () => { vi.advanceTimersByTime(1_500); });
      expect(line()).toBe(`${K.channelPostsImageConfirming} ${(koMessages.common as Record<string, string>).backgroundJobSlow}`);
      // 유나 CHANGES(PR 4773) — 360에서 «…계속 처리돼 / 요»로 끊기지 않게.
      expect(container.querySelector('[data-testid="channel-post-video-upload-progress"]')?.classList.contains('break-keep')).toBe(true);
      await act(async () => { release(); });
      await flush();
      await flush();
      expect(line()).toBeNull();
      expect(container.querySelector('[data-testid="channel-post-video-preview"]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('⭐업로드 왕복 — requesting_url→uploading(%)→confirming→성공, video 상태 반영+커버 라벨 전환', async () => {
    stubXhrForVideoUpload();
    stubFetch({ videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 1 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-video-preview"]')?.getAttribute('src'))
      .toBe('https://storage.googleapis.com/bucket/channel-media/o/d1/x.mp4');
    // §17-23⑤-1(유나 確定 06:03Z) — 라벨 없음·순서=길이·해상도·코덱·용량.
    expect(container.querySelector('[data-testid="channel-post-video-meta"]')?.textContent)
      .toBe('12.5초 · 1080×1920 · H.264 · 19.1 MB');
    // §17-23④ — 영상이 있으면 이미지 구역은 「커버」가 된다(컴포넌트·경로는 그대로).
    expect(container.querySelector('[data-testid="channel-post-image-attach"] span')?.textContent).toBe('커버');
    expect(container.querySelector('[data-testid="channel-post-image-attach-trigger"]')?.textContent).toBe('커버 선택');
    expect(container.querySelector('[data-testid="channel-post-video-attach-trigger"]')?.textContent).toBe('영상 바꾸기');
  });

  // story #3591(§17-23④ 짝, PO 確定 2026-09-06) — 영상 붙은 초안의 커버 규격 태그가
  // 캐러셀 비율(image_aspect_min/max)을 그대로 말해 3586 거부 문장("9:16이어야")과
  // 한 화면에서 다른 세계였다. 비율 조각만 videoSpec 이름표로 바뀌고 나머지(형식·
  // 용량·너비·색상공간)는 이미지 규격 그대로인지 고정.
  it('⭐#3591 — 영상 첨부 後 커버 규격 태그는 videoSpec 이름표(9:16)를 쓰고 캐러셀 범위(1:1.25)는 안 보인다', async () => {
    stubXhrForVideoUpload();
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, videoMaxSeconds: 90, videoMinSeconds: 3,
      videoAspectTarget: 0.5625, videoCodecs: ['avc1'],
      imageMaxCount: 1, imageAspectMin: 0.8, imageAspectMax: 1.91,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const specTag = container.querySelector('[data-testid="channel-post-image-spec-tag"]')?.textContent ?? '';
    expect(specTag).toContain('9:16');
    expect(specTag).not.toContain('1:1.25');
    expect(specTag).not.toContain('~');
    // 나머지 조각은 이미지 규격 그대로(형식·용량·너비·색상공간 무변).
    expect(specTag).toContain('320');
    expect(specTag).toContain('1440');
    expect(specTag).toContain('sRGB');
  });

  it('⭐#3591 — 영상 없으면 커버 분기가 안 타고 캐러셀 범위(1:1.25 ~ 1.91:1)가 그대로 뜬다(회귀)', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024,
      imageMaxCount: 1, imageAspectMin: 0.8, imageAspectMax: 1.91,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const specTag = container.querySelector('[data-testid="channel-post-image-spec-tag"]')?.textContent ?? '';
    expect(specTag).toContain('1:1.25 ~ 1.91:1');
    expect(specTag).not.toContain('9:16');
  });

  // story #3590(유나 §17-23⑤-1 정정, 페드루 PO 確定 2026-09-06, BE #3944 additive) —
  // 업로드 직후엔 메타 줄이 섰지만 재진입(단건 재조회)에서는 draft.video_url만
  // 실어 사라졌다. draft.video_meta seed로 재로드에서도 confirm 응답과 같은
  // 필드명·같은 문장이 서는지 고정(새 문구 조립 0).
  it('⭐#3590 — 재로드에서도 draft.video_meta로 메타 줄이 confirm 응답과 같은 문장으로 선다', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 1,
      draftDetail: {
        video_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/x.mp4',
        video_meta: { duration_seconds: 12.5, width: 1080, height: 1920, codec: 'avc1', original_bytes: 20000000 },
      } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-video-meta"]')?.textContent)
      .toBe('12.5초 · 1080×1920 · H.264 · 19.1 MB');
  });

  it('⭐#3590 — video_meta가 없으면(BE 미착지·video_row 없음) 재로드는 여전히 메타 줄을 안 그린다(회귀)', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 1,
      draftDetail: { video_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/x.mp4' } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-video-meta"]')).toBeNull();
  });

  // story #3577(유나 헤더 실측·페드루 PO 지적 2026-09-06) — putVideoWithProgress
  // 내부(구 :1133)와 호출부(:1173)가 둘 다 Content-Type을 세팅해 XHR이
  // setRequestHeader를 같은 헤더 이름으로 두 번 불러 "video/mp4, video/mp4"로
  // 이어붙는 결함(GCS V4 서명 불일치 → PUT 403, dev 영상 첨부 100% 실패).
  it('⭐PUT 요청 — Content-Type이 정확히 1회, required_put_headers 없으면 file.type으로 세팅된다', async () => {
    const { setHeaderCalls } = stubXhrForVideoUpload();
    stubFetch({ videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 1 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const contentTypeCalls = setHeaderCalls.filter(([k]) => k.toLowerCase() === 'content-type');
    expect(contentTypeCalls.length).toBe(1);
    expect(contentTypeCalls[0][1]).toBe('video/mp4');
  });

  it('⭐PUT 요청 — required_put_headers가 Content-Type을 정하면(BE 정본) 그 값이 이기고 여전히 1회뿐이다', async () => {
    const { setHeaderCalls } = stubXhrForVideoUpload();
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024, imageMaxCount: 1,
      onVideoUploadUrl: () => ({
        status: 200,
        body: {
          upload_url: 'https://storage.example/video-put', object_path: 'channel-media/o/d1/x.mp4',
          expires_at: '2026-09-06T12:10:00Z', max_bytes: 104857600,
          required_put_headers: { 'Content-Type': 'video/mp4; codecs=avc1' },
        },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const contentTypeCalls = setHeaderCalls.filter(([k]) => k.toLowerCase() === 'content-type');
    expect(contentTypeCalls.length).toBe(1);
    expect(contentTypeCalls[0][1]).toBe('video/mp4; codecs=avc1');
  });

  it('메타 한 줄 — 소수 첫째 자리·0이면 생략(trimTrailingZero 형, 13.0초 → "13초")', async () => {
    stubXhrForVideoUpload();
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024,
      onVideoConfirm: () => ({
        status: 201,
        body: {
          video_id: 'vid1', draft_id: DRAFT_ID, version_id: 'v2', version: 2,
          duration_seconds: 13.0, width: 1080, height: 1920, codec: 'hvc1',
          original_bytes: 1024 * 1024, video_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/x.mp4',
        },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-video-meta"]')?.textContent)
      .toBe('13초 · 1080×1920 · HEVC · 1.0 MB');
  });

  it('업로드 진행 中엔 저장·상신·예약이 막히고 사유 문구가 뜬다(B2와 동형)', async () => {
    let releaseUpload: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseUpload = resolve; });
    class GatedXHR {
      upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
      onload: (() => void) | null = null;
      status = 0;
      open() {}
      setRequestHeader() {}
      async send() {
        await gate;
        this.status = 200;
        this.onload?.();
      }
    }
    vi.stubGlobal('XMLHttpRequest', GatedXHR);
    stubFetch({ videoMaxBytes: 100 * 1024 * 1024 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-video-upload-in-progress-reason"]')).not.toBeNull();

    releaseUpload!();
    await flush();
  });

  it('⭐422 CHANNEL_VIDEO_ASPECT_RATIO_REJECTED — 서버 message 그대로 렌더된다', async () => {
    stubXhrForVideoUpload();
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024,
      onVideoConfirm: () => ({
        status: 422, body: { detail: { code: 'CHANNEL_VIDEO_ASPECT_RATIO_REJECTED', message: '비율이 9:16을 벗어납니다(서버 메시지 예시)' } },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-video-upload-error"] p')?.textContent ?? '';
    // 유나 CHANGES(PR 4773 · 5865894914) — 오류 문장이 낱말 가운데서 끊기지 않게.
    expect(container.querySelector('[data-testid="channel-post-video-upload-error"] p')?.classList.contains('break-keep')).toBe(true);
    expect(errorText).toBe('비율이 9:16을 벗어납니다(서버 메시지 예시)');
  });

  // story #3575(⑤, 유나 §17-23③/⑤ 확定 2026-09-06) — PUT 실패를 응답 있음/없음
  // 둘로 가른다. 응답 있음(상태코드 앎)은 "다시 시도" 없이 상태코드+서버 응답
  // 보기만(재시도해도 같은 실패일 수 있다 — 규격/서명 문제).
  it('⭐PUT 실패(응답 있음, 403) — 상태코드 문구+「서버 응답 보기」(재시도 문장 없음)', async () => {
    stubXhrForVideoUpload({ status: 403, responseText: '<Error>SignatureDoesNotMatch</Error>' });
    stubFetch({ videoMaxBytes: 100 * 1024 * 1024 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-video-upload-error"] p')?.textContent ?? '';
    expect(errorText).toBe(koMessages.content.errorChannelVideoUploadFailedWithStatus.replace('{status}', '403'));
    expect(errorText).not.toContain('다시 시도');
    expect(
      [...container.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === koMessages.content.errorRawDetailsToggle),
    ).not.toBeUndefined();
  });

  // 응답 없음(네트워크 미도달)만 "연결을 확인한 뒤 다시 시도"가 맞는 말 — 서버
  // 응답이 아예 없으니 raw로 보여줄 것도 없다(toggle 미표시).
  it('⭐PUT 실패(응답 없음, 네트워크) — 재시도 문장이 있고 「서버 응답 보기」는 없다', async () => {
    stubXhrForVideoUpload({ networkError: true });
    stubFetch({ videoMaxBytes: 100 * 1024 * 1024 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-video-upload-error"] p')?.textContent ?? '';
    expect(errorText).toBe('영상을 올리지 못했어요 — 서버에 닿지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.');
    expect(
      [...container.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === koMessages.content.errorRawDetailsToggle),
    ).toBeUndefined();
  });

  // story #3575(BE #3574, 페드루 PO 確定 2026-09-06) — 화면 상한 1이 정상 경로를
  // 이미 막지만, 레이스 등으로 서버까지 도달 시 방어선 회귀 0(서버 message 그대로).
  it('⭐422 CHANNEL_VIDEO_REQUIRES_SINGLE_COVER(confirm) — 서버 message 그대로 렌더된다', async () => {
    stubXhrForVideoUpload();
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024,
      onVideoConfirm: () => ({
        status: 422, body: { detail: { code: 'CHANNEL_VIDEO_REQUIRES_SINGLE_COVER', message: '영상에는 커버 1장만 첨부할 수 있습니다(서버 메시지 예시)' } },
      }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-video-upload-error"] p')?.textContent ?? '';
    expect(errorText).toBe('영상에는 커버 1장만 첨부할 수 있습니다(서버 메시지 예시)');
  });

  // story #3575(⑤ 조건 1, 페드루 PO 지적 2026-09-06) — urlRes.ok=true(2xx)인데 본문에
  // .data가 없는 잔존 분기. 응답은 왔으니 "응답 있음" 갈래(상태코드+raw), 「다시 시도」
  // 문장은 없다.
  it('⭐upload-url 응답 200인데 본문에 .data가 없음 — 상태코드 문구+raw(응답 있음 갈래)', async () => {
    stubXhrForVideoUpload();
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024,
      onVideoUploadUrl: () => ({ status: 200, body: null }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-video-upload-error"] p')?.textContent ?? '';
    expect(errorText).toBe(koMessages.content.errorChannelVideoUploadFailedWithStatus.replace('{status}', '200'));
    expect(
      [...container.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === koMessages.content.errorRawDetailsToggle),
    ).not.toBeUndefined();
  });

  // confirm 쪽도 동형(응답 있음 갈래) — 그리고 이 함수 전체를 감싸는 catch는 이제
  // "응답 자체가 없다"(fetch가 던지는 예외 — 네트워크 단절류) 갈래만 남는다는 것을
  // 같이 pin(HTTP 오류는 throw 없이 res.ok=false로 오므로 이 catch는 진짜 미도달만 잡는다).
  it('⭐confirm이 던지는 예외(네트워크 단절) — 재시도 문장(응답 없음 갈래), raw 없음', async () => {
    stubXhrForVideoUpload();
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024,
      onVideoConfirm: () => { throw new Error('network down'); },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const input = container.querySelector('[data-testid="channel-post-video-file-input"]') as HTMLInputElement;
    const file = new File(['x'], 'a.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    const errorText = container.querySelector('[data-testid="channel-post-video-upload-error"] p')?.textContent ?? '';
    expect(errorText).toBe('영상을 올리지 못했어요 — 서버에 닿지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.');
    expect(
      [...container.querySelectorAll('details')].find((d) => d.querySelector('summary')?.textContent === koMessages.content.errorRawDetailsToggle),
    ).toBeUndefined();
  });

  it('⭐승인 카드 — draft.video_url이 있으면 <video>를, 없으면 썸네일만 그린다', async () => {
    stubFetch({
      videoMaxBytes: 100 * 1024 * 1024,
      draftDetail: {
        video_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/existing.mp4',
        thumbnail_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/cover.jpg',
        publication_id: null,
      } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const video = container.querySelector('[data-testid="channel-post-approval-video"]') as HTMLVideoElement;
    expect(video?.getAttribute('src')).toBe('https://storage.googleapis.com/bucket/channel-media/o/d1/existing.mp4');
    expect(video?.getAttribute('poster')).toBe('https://storage.googleapis.com/bucket/channel-media/o/d1/cover.jpg');
    expect(container.querySelector('[data-testid="channel-post-approval-thumbnail"]')).toBeNull();
  });

  it('video_url 없으면(BE 미착지·영상 미첨부) 승인 카드는 기존처럼 썸네일만', async () => {
    stubFetch({
      draftDetail: { thumbnail_url: 'https://storage.googleapis.com/bucket/channel-media/o/d1/cover.jpg' } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-approval-video"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-approval-thumbnail"]')).not.toBeNull();
  });
});

describe('ChannelPostEditPage — 스레드 이어쓰기(story #3808 PR5b-2, 페드루 PO 確定 2026-09-12)', () => {
  it('⭐image_max_count와 동형 — thread_max_segments=0(미지원)이면 목록 UI 자체를 안 그린다', async () => {
    stubFetch({ threadMaxSegments: 0 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-thread-editor"]')).toBeNull();
  });

  it('⭐thread_max_segments>0이면 목록 UI가 뜨고, 「이어쓰기 추가」로 세그먼트를 늘릴 수 있다', async () => {
    stubFetch({ threadMaxSegments: 10 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-thread-editor"]')).not.toBeNull();
    const addBtn = container.querySelector('[data-testid="channel-post-thread-segment-add"]') as HTMLButtonElement;
    await act(async () => { addBtn.click(); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-thread-segment-field-0"]')).not.toBeNull();
    // 발견 즉시 수정(2026-09-12) — thread_max_segments는 헤드 제외 이어쓰기 배열
    // «자체»의 상한(channel_adapters.py 도크스트링·_validate_thread_segments 그대로)
    // 이라, 카운터도 이어쓰기 개수 대 상한으로 같은 단위 비교한다(헤드+1 아님).
    expect(container.querySelector('[data-testid="channel-post-thread-count"]')?.textContent).toContain('1 / 10');
  });

  it('⭐세그먼트 입력 후 삭제하면 목록에서 사라지고 총 건수가 다시 준다', async () => {
    stubFetch({ threadMaxSegments: 10 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-thread-segment-add"]') as HTMLButtonElement).click(); });
    await flush();

    const removeBtn = container.querySelector('[data-testid="channel-post-thread-segment-remove-0"]') as HTMLButtonElement;
    await act(async () => { removeBtn.click(); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-thread-segment-field-0"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-thread-count"]')?.textContent).toContain('0 / 10');
  });

  it('⭐이어쓰기 목록이 있으면 저장 요청 body에 channel_payload.thread로 실린다', async () => {
    let savedBody: unknown;
    stubFetch({ threadMaxSegments: 10, onSave: (body) => { savedBody = body; return { status: 201, body: { draft_id: DRAFT_ID, version_id: 'v2', version: 2 } }; } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-thread-segment-add"]') as HTMLButtonElement).click(); });
    await flush();
    const seg = container.querySelector('[data-testid="channel-post-thread-segment-field-0"]') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(seg, '두 번째 세그먼트'); seg.dispatchEvent(new Event('input', { bubbles: true })); seg.dispatchEvent(new Event('change', { bubbles: true })); });
    await act(async () => { (container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).click(); });
    await flush();

    expect(savedBody).toMatchObject({ channel_payload: { thread: ['두 번째 세그먼트'] } });
  });

  it('⭐이어쓰기 목록이 비어 있으면(스레드 아님) 저장 요청 channel_payload는 null(빈 배열 아님)', async () => {
    let savedBody: unknown;
    stubFetch({ threadMaxSegments: 10, onSave: (body) => { savedBody = body; return { status: 201, body: { draft_id: DRAFT_ID, version_id: 'v2', version: 2 } }; } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).click(); });
    await flush();

    expect(savedBody).toMatchObject({ channel_payload: null });
  });

  it('⭐페드루 PO 確定(b) — 이어쓰기 개수=thread_max_segments 도달 시 「이어쓰기 추가」가 비활성화된다', async () => {
    // 발견 즉시 수정(2026-09-12) — thread_max_segments는 헤드 제외 이어쓰기 배열
    // «자체»의 상한이다(channel_adapters.py 도크스트링·BE _validate_thread_segments의
    // `len(thread) > max_segments` 그대로) — 헤드를 더한 값과 비교하면 실제 상한보다
    // 하나 먼저 잠그는 off-by-one이 된다(이 테스트가 예전엔 그 결함을 "정상"으로 pin
    // 하고 있었다 — 페드루 PO가 캡처①에서 실측으로 잡음).
    stubFetch({ threadMaxSegments: 2 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const addBtn = container.querySelector('[data-testid="channel-post-thread-segment-add"]') as HTMLButtonElement;
    await act(async () => { addBtn.click(); });
    await flush();
    expect(addBtn.disabled).toBe(false); // 이어쓰기 1개 < 상한 2 — 아직 추가 가능해야 한다.
    await act(async () => { addBtn.click(); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-thread-count"]')?.textContent).toContain('2 / 2');
    expect(addBtn.disabled).toBe(true);
  });

  it('⭐로드된 버전의 channel_payload.thread가 편집기 목록에 그대로 seed된다(재편집)', async () => {
    stubFetch({
      threadMaxSegments: 10,
      versions: [{ ...VERSION_1, channel_payload: { thread: ['기존 이어쓰기 1', '기존 이어쓰기 2'] } }],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-thread-segment-field-0"]') as HTMLTextAreaElement)?.value).toBe('기존 이어쓰기 1');
    expect((container.querySelector('[data-testid="channel-post-thread-segment-field-1"]') as HTMLTextAreaElement)?.value).toBe('기존 이어쓰기 2');
    expect(container.querySelector('[data-testid="channel-post-thread-count"]')?.textContent).toContain('2 / 10');
  });

  it('⭐부분 실패(N=3 중 seq2 실패) — 상태 낱말이 배열에서 계산돼 뜨고, 발행 버튼 라벨이 「나머지 이어서 발행」으로 바뀐다', async () => {
    stubFetch({
      threadMaxSegments: 10,
      versions: [{ ...VERSION_1, channel_payload: { thread: ['세그먼트 2', '세그먼트 3'] } }],
      // 페드루 PO 실측 지적(2026-09-12 07:08Z) — publication_status/published_at은
      // «헤드»(seq=1) 기준(list_channel_post_drafts 배치③, setdefault=최저 sequence)
      // 이라 부분 실패에서도 'published'다. 이 픽스처가 예전엔 'failed'로 잘못
      // 적혀 있어(실 BE 응답과 안 맞음) 아래 「이미 발행됐습니다」 잠금 결함을
      // 이 테스트가 못 잡았다 — 원인 그대로 pin.
      draftDetail: {
        publication_id: 'pub-1', publication_status: 'published',
        permalink: 'https://x.com/1', published_at: '2026-09-12T00:00:00Z',
        thread_segments: [
          { sequence: 1, status: 'published', external_id: 'tw-1', permalink: 'https://x.com/1', error_code: null },
          { sequence: 2, status: 'failed', external_id: null, permalink: null, error_code: 'CHANNEL_RATE_LIMITED' },
        ],
      } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const statusText = container.querySelector('[data-testid="channel-post-thread-status"]')?.textContent ?? '';
    expect(statusText).toContain('3');
    expect(statusText).toContain('1');
    expect(statusText).toContain('2');
    const publishBtn = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    expect(publishBtn?.textContent).toBe(koMessages.content.channelPostsThreadContinuePublishCta);
    // 페드루 PO CHANGES(2026-09-12 07:08Z) — 「이미 발행됐습니다」 방어망은 헤드
    // body-unchanged 축이지 «나머지 세그먼트 미완주»를 답하는 질문이 아니다. 버튼은
    // 반드시 활성이어야 하고, 대신 재개 안내(몇 번째부터 몇 건)가 그 문구를 대신한다.
    expect(publishBtn?.disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-publish-disabled-reason"]')).toBeNull();
    const hint = container.querySelector('[data-testid="channel-post-thread-continue-hint"]')?.textContent ?? '';
    expect(hint).toContain('2');
  });

  it('⭐전부 발행 완료(N=3)면 상태 낱말이 완료형으로 뜨고 발행 버튼은 기존 라벨 그대로', async () => {
    stubFetch({
      threadMaxSegments: 10,
      versions: [{ ...VERSION_1, channel_payload: { thread: ['세그먼트 2', '세그먼트 3'] } }],
      draftDetail: {
        publication_id: 'pub-1', publication_status: 'published',
        permalink: 'https://x.com/1', published_at: '2026-09-12T00:00:00Z',
        thread_segments: [
          { sequence: 1, status: 'published', external_id: 'tw-1', permalink: 'https://x.com/1', error_code: null },
          { sequence: 2, status: 'published', external_id: 'tw-2', permalink: 'https://x.com/2', error_code: null },
          { sequence: 3, status: 'published', external_id: 'tw-3', permalink: 'https://x.com/3', error_code: null },
        ],
      } as never,
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const statusText = container.querySelector('[data-testid="channel-post-thread-status"]')?.textContent ?? '';
    expect(statusText).toContain('3');
    expect(statusText).not.toContain('실패');
  });

  it('⭐thread_segments가 없으면(스레드 아닌 일반 채널) 상태 낱말 블록 자체가 안 뜬다(회귀 0)', async () => {
    stubFetch({ threadMaxSegments: 0 });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-thread-status"]')).toBeNull();
  });

  it('⭐이어쓰기 세그먼트 하나가 한도를 넘으면 상신 버튼이 비활성화된다(BE _validate_thread_segments와 같은 축을 FE가 선차단)', async () => {
    // 헤드 텍스트 자체가 이미 한도를 넘으면 isOverLimit이 먼저 잠가 이 테스트가
    // «세그먼트» 축을 실측하는지 안 하는지 구별이 안 된다 — 헤드는 한도 안으로.
    stubFetch({ threadMaxSegments: 10, maxTextLength: 5, versions: [{ ...VERSION_1, text: '헤드5자' }] });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-thread-segment-add"]') as HTMLButtonElement).click(); });
    await flush();
    const seg = container.querySelector('[data-testid="channel-post-thread-segment-field-0"]') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(seg, '123456'); seg.dispatchEvent(new Event('input', { bubbles: true })); seg.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-submit-button"]')?.hasAttribute('disabled')).toBe(true);
  });

  it('⭐어댑터 상한이 기존 저장분보다 낮아진 경우(예: 하향 조정) — 로드 시점에 이미 초과면 상신 버튼도 비활성화된다', async () => {
    // thread_max_segments는 헤드 제외 이어쓰기 배열 자체의 상한 — 이어쓰기 2개가
    // 상한을 넘으려면 상한이 1이어야 한다(2였다면 정확히 상한과 같아 초과가 아님).
    stubFetch({
      threadMaxSegments: 1,
      versions: [{ ...VERSION_1, channel_payload: { thread: ['세그먼트 2', '세그먼트 3'] } }],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-thread-over-cap"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-submit-button"]')?.hasAttribute('disabled')).toBe(true);
  });

  it('양성대조 — 한도 안(5자 이하)이면 이어쓰기가 있어도 상신 버튼은 그대로 활성', async () => {
    // 헤드 텍스트 자체가 이미 5자를 넘으면(고정 픽스처 VERSION_1) isOverLimit이
    // 먼저 잠가 이 테스트가 뭘 실측하는지 흐려진다 — 헤드도 한도 안으로 줄인다.
    stubFetch({ threadMaxSegments: 10, maxTextLength: 5, versions: [{ ...VERSION_1, text: '헤드5자' }] });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-thread-segment-add"]') as HTMLButtonElement).click(); });
    await flush();
    const seg = container.querySelector('[data-testid="channel-post-thread-segment-field-0"]') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(seg, '12345'); seg.dispatchEvent(new Event('input', { bubbles: true })); seg.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-submit-button"]')?.hasAttribute('disabled')).toBe(false);
  });
});

// story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — YouTube 구조화 메타데이터
// (제목·태그·카테고리·공개범위)+영상 필수+감사 미완 공개범위 잠금.
describe('ChannelPostEditPage — YouTube 메타데이터(story #3815 PR4)', () => {
  it('youtube_metadata_required=false(다른 채널)이면 카드 자체를 안 그린다', async () => {
    stubFetch({ youtubeMetadataRequired: false });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-youtube-metadata-editor"]')).toBeNull();
  });

  it('youtube_metadata_required=true — 카드가 뜨고 제목·태그·카테고리·공개범위 필드가 모두 있다', async () => {
    stubFetch({ youtubeMetadataRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-youtube-metadata-editor"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-youtube-title-field"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-youtube-tags-field"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-youtube-category-field"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="channel-post-youtube-privacy-field"]')).not.toBeNull();
    // 챕터 도움 문구도 이 게이트 밑(youtube만).
    expect(container.querySelector('[data-testid="channel-post-youtube-chapters-hint"]')).not.toBeNull();
  });

  it('제목이 비어 있으면 사유가 뜨고 상신·예약 상신이 막히지만 저장은 그대로 활성', async () => {
    stubFetch({ youtubeMetadataRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-youtube-title-required-reason"]')).not.toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('제목을 채우면 사유가 사라지고 상신이 풀린다', async () => {
    stubFetch({ youtubeMetadataRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const titleInput = container.querySelector('[data-testid="channel-post-youtube-title-field"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(titleInput, '제목'); titleInput.dispatchEvent(new Event('input', { bubbles: true })); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-youtube-title-required-reason"]')).toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  // story #3815 PR4 그라운딩(2026-09-12, BE 4225 실측) — 발견 즉시 수정: 태그 합
  // 500자 초과는 BE가 어디서도 catch 안 하는 예외라(맨 500 사각) 상신 자체를 막는다.
  it('태그 합계가 500자 초과 — 사유가 뜨고 상신이 막힌다(BE 미포착 예외 방지)', async () => {
    stubFetch({ youtubeMetadataRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const titleInput = container.querySelector('[data-testid="channel-post-youtube-title-field"]') as HTMLInputElement;
    const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { inputSetter.call(titleInput, '제목'); titleInput.dispatchEvent(new Event('input', { bubbles: true })); });
    const tagsInput = container.querySelector('[data-testid="channel-post-youtube-tags-field"]') as HTMLInputElement;
    await act(async () => { inputSetter.call(tagsInput, 'a'.repeat(501)); tagsInput.dispatchEvent(new Event('input', { bubbles: true })); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-youtube-tags-too-long-reason"]')).not.toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelector('[data-testid="channel-post-schedule-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
    // 저장은 이미지/영상 필수 축과 무관(본문만 먼저 쓰는 길을 막지 않는다) — 같은 원칙.
    expect((container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).disabled).toBe(false);
    // story #3815 PR4 CHANGES 4(페드루 PO 決定 2026-09-12 15:29Z) — 카운터·차단·
    // 필드가 한 세계(카운터만 빨강이고 테두리는 포커스 초록이면 어긋난 신호).
    expect(tagsInput.getAttribute('aria-invalid')).toBe('true');
  });

  it('태그 합계가 500자 이하 — 필드는 aria-invalid 없음(정상 상태)', async () => {
    stubFetch({ youtubeMetadataRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const tagsInput = container.querySelector('[data-testid="channel-post-youtube-tags-field"]') as HTMLInputElement;
    expect(tagsInput.getAttribute('aria-invalid')).toBe('false');
  });

  it('태그 합계가 500자 이하로 돌아오면 사유가 사라지고 상신이 풀린다', async () => {
    stubFetch({ youtubeMetadataRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const titleInput = container.querySelector('[data-testid="channel-post-youtube-title-field"]') as HTMLInputElement;
    const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { inputSetter.call(titleInput, '제목'); titleInput.dispatchEvent(new Event('input', { bubbles: true })); });
    const tagsInput = container.querySelector('[data-testid="channel-post-youtube-tags-field"]') as HTMLInputElement;
    await act(async () => { inputSetter.call(tagsInput, 'a'.repeat(501)); tagsInput.dispatchEvent(new Event('input', { bubbles: true })); });
    await flush();
    await act(async () => { inputSetter.call(tagsInput, '짧은태그'); tagsInput.dispatchEvent(new Event('input', { bubbles: true })); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-youtube-tags-too-long-reason"]')).toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('video_required=true·영상 0개 — 사유가 뜨고 상신이 막힌다(image_required 동형)', async () => {
    stubFetch({ videoRequired: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-video-required-reason"]')).not.toBeNull();
    expect((container.querySelector('[data-testid="channel-post-submit-button"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('video_required=false(다른 채널)이면 영상 0개여도 사유가 안 뜬다', async () => {
    stubFetch({ videoRequired: false });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect(container.querySelector('[data-testid="channel-post-video-required-reason"]')).toBeNull();
  });

  it('privacy_locked=true — 공개범위 select가 비활성이고 잠금 안내 문구가 뜬다', async () => {
    stubFetch({ youtubeMetadataRequired: true, privacyLocked: true });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const select = container.querySelector('[data-testid="channel-post-youtube-privacy-field"]') as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(select.value).toBe('private');
    expect(container.querySelector('[data-testid="channel-post-youtube-privacy-locked-note"]')).not.toBeNull();
  });

  it('privacy_locked=false — 공개범위 select가 활성이고 잠금 안내 문구가 없다', async () => {
    stubFetch({ youtubeMetadataRequired: true, privacyLocked: false });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const select = container.querySelector('[data-testid="channel-post-youtube-privacy-field"]') as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-youtube-privacy-locked-note"]')).toBeNull();
  });

  it('저장 시 title·tags·categoryId·privacyStatus가 channel_payload 최상위에 camelCase로 실린다(PO 正정 2026-09-12 13:26Z — BE 4225가 최상위 키를 읽는다)', async () => {
    let savedBody: unknown;
    stubFetch({
      youtubeMetadataRequired: true,
      onSave: (body) => { savedBody = body; return { status: 201, body: { draft_id: DRAFT_ID, version_id: 'v2', version: 2 } }; },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    const titleInput = container.querySelector('[data-testid="channel-post-youtube-title-field"]') as HTMLInputElement;
    const inputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { inputSetter.call(titleInput, '제목'); titleInput.dispatchEvent(new Event('input', { bubbles: true })); });
    const tagsInput = container.querySelector('[data-testid="channel-post-youtube-tags-field"]') as HTMLInputElement;
    await act(async () => { inputSetter.call(tagsInput, '태그1, 태그2'); tagsInput.dispatchEvent(new Event('input', { bubbles: true })); });
    const categorySelect = container.querySelector('[data-testid="channel-post-youtube-category-field"]') as HTMLSelectElement;
    const selectSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
    await act(async () => { selectSetter.call(categorySelect, '10'); categorySelect.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).click(); });
    await flush();

    expect(savedBody).toMatchObject({
      channel_payload: { title: '제목', tags: ['태그1', '태그2'], categoryId: '10', privacyStatus: 'private' },
    });
  });

  it('youtube_metadata_required=false면 저장 body의 channel_payload는 null(youtube 필드 자체가 없다)', async () => {
    let savedBody: unknown;
    stubFetch({
      youtubeMetadataRequired: false,
      onSave: (body) => { savedBody = body; return { status: 201, body: { draft_id: DRAFT_ID, version_id: 'v2', version: 2 } }; },
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-save-button"]') as HTMLButtonElement).click(); });
    await flush();

    expect(savedBody).toMatchObject({ channel_payload: null });
  });

  it('로드된 버전의 channel_payload(최상위 camelCase)가 편집기 필드에 그대로 seed된다(재편집)', async () => {
    stubFetch({
      youtubeMetadataRequired: true,
      versions: [{ ...VERSION_1, channel_payload: { title: '기존 제목', tags: ['a', 'b'], categoryId: '20', privacyStatus: 'public' } }],
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();

    expect((container.querySelector('[data-testid="channel-post-youtube-title-field"]') as HTMLInputElement).value).toBe('기존 제목');
    expect((container.querySelector('[data-testid="channel-post-youtube-tags-field"]') as HTMLInputElement).value).toBe('a, b');
    expect((container.querySelector('[data-testid="channel-post-youtube-category-field"]') as HTMLSelectElement).value).toBe('20');
    expect((container.querySelector('[data-testid="channel-post-youtube-privacy-field"]') as HTMLSelectElement).value).toBe('public');
  });

  // story #3815 PR4(페드루 PO 決定 2026-09-12 14:59Z) — 「게시됨(비공개)」 배지는
  // draft.publication_privacy_locked(BE 갭이라 디디 소 PR 착지 전엔 항상 undefined)가
  // 있으면 그 값을 우선하고, 없을 때만 연결 레벨 현재 privacy_locked로 대리한다.
  describe('게시됨(비공개) 배지 — 발행물 필드 우선·연결 레벨 대리(임시)', () => {
    const PUBLISHED_DRAFT_DETAIL = {
      gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1',
      publication_status: 'published' as const, permalink: 'https://youtube-sandbox.invalid/watch?v=x',
      external_id: 'sandbox-youtube-1', published_at: '2026-09-12T00:00:00Z', publication_id: 'pub-yt-1',
    };

    it('BE 필드 미노출(undefined) — 연결 레벨 privacy_locked=true로 대리해 배지가 뜬다', async () => {
      stubFetch({ youtubeMetadataRequired: true, privacyLocked: true, draftDetail: PUBLISHED_DRAFT_DETAIL });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect(container.querySelector('[data-testid="channel-post-youtube-published-private-badge"]')).not.toBeNull();
    });

    it('BE 필드가 false로 옴 — 연결이 지금 잠겨 있어도 그 발행물은 안 잠겼던 역사적 사실을 우선한다(배지 없음)', async () => {
      stubFetch({
        youtubeMetadataRequired: true, privacyLocked: true,
        draftDetail: { ...PUBLISHED_DRAFT_DETAIL, publication_privacy_locked: false },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect(container.querySelector('[data-testid="channel-post-youtube-published-private-badge"]')).toBeNull();
    });

    it('BE 필드가 true로 옴 — 연결이 지금 안 잠겨 있어도 그 발행물이 잠겼던 역사적 사실을 우선한다(배지 뜸)', async () => {
      stubFetch({
        youtubeMetadataRequired: true, privacyLocked: false,
        draftDetail: { ...PUBLISHED_DRAFT_DETAIL, publication_privacy_locked: true },
      });
      await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
      await flush();

      expect(container.querySelector('[data-testid="channel-post-youtube-published-private-badge"]')).not.toBeNull();
    });
  });
});

// story #4264(유나 4632 CHANGES) — needs_check(«나갔는지 모름»)면 «발행» 버튼이 확인 없이 다시 보내는 문이 된다(`POST …/publish` → 기존
// command → 어댑터 재호출). 발행 버튼을 잠그고 버튼 밖에 사유 문장(배지의 «확인했어요 · 다시 시도»로 안내) · not_sent는 그대로 열림.
// 뮤테이션: 발행 disabled에서 `isNeedsCheckGate`를 빼면 첫 테스트 RED.
describe('발행 버튼 — needs_check면 잠금(story #4264 · 유나)', () => {
  // 승인 · 봉인 일치(발행 가능) 초안 — 잠금 사유가 needs_check 하나뿐이게.
  const PUBLISHABLE = { gate_status: 'approved', sealed_content_sha256: 'h1', body_sha256: 'h1' };
  // story #4290 — 잠금 줄은 배지 재시도를 지금 누를 수 있을 때(서버 command_retryable)만 그 버튼을 가리킨다. pending ∧ needs_check는
  // 서버가 재시도 불가라 버튼을 가리키지 않는 문장.
  const lockedWithButton = koMessages.content.channelPostsPublishLockedNeedsCheck.replace('{cta}', koMessages.content.channelPostsFailureCheckedRetryCta);
  it.each([
    ['dead_letter ∧ needs_check', { command_status: 'dead_letter', failure_kind: 'needs_check', command_id: 'cmd-nc' }, lockedWithButton],
    ['pending ∧ needs_check', { command_status: 'pending', failure_kind: 'needs_check', command_id: 'cmd-nc' }, koMessages.content.channelPostsPublishLockedNeedsCheckNoRetry],
  ])('⭐%s — 발행 버튼 비활성 · 사유 문장(재시도 가능하면 배지 버튼을 가리킴)', async (_label, detail, expected) => {
    stubFetch({ draftDetail: { ...PUBLISHABLE, ...detail } as Record<string, unknown> });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const publish = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    expect(publish.disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-publish-locked-needs-check"]')?.textContent).toBe(expected);
  });

  // story #4290(유나 05:16Z) — 서버가 지금 재시도 불가(command_retryable=false)라고 하면 배지는 끝난 «곧 열려요» 대신 «지금은 다시 시도할
  // 수 없어요 — 새로고침…», 잠금 줄은 못 누르는 버튼을 가리키지 않는 문장. 뮤테이션: 잠금 줄이 command_retryable을 안 보면 RED.
  it('⭐#4290 — needs_check인데 서버가 재시도 불가 → 배지 사유 «지금은 다시 시도할 수 없어요…» · 잠금 줄은 버튼을 가리키지 않음', async () => {
    stubFetch({ draftDetail: { ...PUBLISHABLE, command_status: 'dead_letter', failure_kind: 'needs_check', command_id: 'cmd-nc', command_retryable: false } as Record<string, unknown> });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    expect(container.querySelector('[data-testid="channel-post-failure-retry-disabled-reason"]')?.textContent)
      .toBe(koMessages.content.channelPostsFailureRetryUnavailable);
    expect(container.querySelector('[data-testid="channel-post-publish-locked-needs-check"]')?.textContent)
      .toBe(koMessages.content.channelPostsPublishLockedNeedsCheckNoRetry);
  });

  it('not_sent(«안 나감»)는 잠그지 않는다 · 사유 문장 없음', async () => {
    stubFetch({ draftDetail: { ...PUBLISHABLE, command_status: 'dead_letter', failure_kind: 'not_sent', command_id: 'cmd-ns' } });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const publish = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    expect(container.querySelector('[data-testid="channel-post-publish-locked-needs-check"]')).toBeNull();
  });

  it('⭐서버가 409 CHANNEL_POST_NEEDS_CHECK로 거절해도 같은 문장 · 버튼이 곧바로 잠긴다', async () => {
    stubFetch({
      draftDetail: PUBLISHABLE,
      onPublish: () => ({ status: 409, body: { detail: {
        code: 'CHANNEL_POST_NEEDS_CHECK', message: 'server', command_id: 'cmd-nc', failure_kind: 'needs_check', command_status: 'dead_letter',
        command_retryable: true,
      } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    const publish = container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement;
    expect(publish.disabled).toBe(false);
    await act(async () => { publish.click(); });
    await flush();
    // 유나 재검(02:05Z) — 빨간 알림 = 일어난 일(«다시 보내지 않았어요» · BE 409 문장) · 외부 영향 줄 0(어댑터를 안 불렀다) · 회색 잠금
    // 줄은 상태로 그대로. 한 화면에 같은 잠금 문장이 두 번 쌓이지 않는다.
    const cta = koMessages.content.channelPostsFailureCheckedRetryCta;
    const refused = koMessages.content.channelPostsPublishRefusedNeedsCheck.replace('{cta}', cta);
    const locked = koMessages.content.channelPostsPublishLockedNeedsCheck.replace('{cta}', cta);
    expect(container.querySelector('[data-testid="channel-post-publish-error-reason"]')?.textContent).toBe(refused);
    expect(container.querySelector('[data-testid="channel-post-publish-external-impact"]')).toBeNull();
    expect(container.querySelector('[data-testid="channel-post-publish-locked-needs-check"]')?.textContent).toBe(locked);
    expect(container.textContent?.split(locked).length).toBe(2);
    expect((container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('⭐409가 pending + needs_check(서버 재시도 불가)면 그 사실 그대로 — 재시도 가능을 지어내지 않는다(까디르 QA ②)', async () => {
    stubFetch({
      draftDetail: PUBLISHABLE,
      onPublish: () => ({ status: 409, body: { detail: {
        code: 'CHANNEL_POST_NEEDS_CHECK', message: 'server', command_id: 'cmd-nc', failure_kind: 'needs_check', command_status: 'pending',
        command_retryable: false,
      } } }),
    });
    await act(async () => { root.render(wrap(<ChannelPostEditPage />)); });
    await flush();
    await act(async () => { (container.querySelector('[data-testid="channel-post-publish-button"]') as HTMLButtonElement).click(); });
    await flush();
    const retry = container.querySelector('[data-testid="channel-post-failure-retry-button"]') as HTMLButtonElement | null;
    expect(retry?.disabled).toBe(true);
    expect(container.querySelector('[data-testid="channel-post-publish-locked-needs-check"]')?.textContent)
      .toBe(koMessages.content.channelPostsPublishLockedNeedsCheckNoRetry);
  });
});
