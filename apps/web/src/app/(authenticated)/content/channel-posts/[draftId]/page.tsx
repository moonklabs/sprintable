'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useConnectRulesHref, useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ErrorState } from '@/components/ds/error-state';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { fetchWithAuth } from '@/lib/db/client';
import { channelConnectionIdentityLabel, useChannelLabel } from '@/lib/channel-label';
import { channelTextLength } from '@/components/content/channel-text-length';
import { parseSitePostApiError, type SitePostApiErrorInfo } from '@/components/content/api-error';
import { deriveChannelPostView, type ChannelPublicationStatus } from '@/components/content/channel-post-status';
import { describeExternalImpact } from '@/components/content/external-impact';
import { contentPostStatusLabelKey } from '@/components/content/post-status';
import { ScheduleAtDialog } from '@/components/content/schedule-at-dialog';
import { parseScheduledAtServerError } from '@/components/content/validate-scheduled-at';
import { extractBackendErrorMessage } from '@/lib/api-error-message';
import { blockedByConnection, blockedReason, deriveFailureAction, WORKER_TICK_BUDGET_TOO_SMALL, type CommandStatus } from '@/components/content/failure-action';
import { FailureActionBadge } from '@/components/content/failure-action-badge';
import { isAwaitingPublishWorker, PUBLISH_WORKER_POLL_MS } from '@/lib/publish-worker-poll';
import { SLOW_JOB_NOTICE_MS, waitForBackgroundJob, type BackgroundJob } from '@/lib/background-job';
import { useResetPassed } from '@/components/content/use-reset-passed';
import { InsightSnapshotBlock, type InsightSnapshot } from '@/components/content/insight-snapshot-block';
import { BoostRequestDialog } from '@/components/content/boost-request-dialog';
import { CommentsSection, deriveCommentsFace, type CommentItem, type CommentsFace, type RawCommentsResponse } from '@/components/content/comments-section';
import type { CommentsRefreshOutcome } from '@/components/content/comments-refresh-button';
import { CommentConvertToTaskDialog } from '@/components/content/comment-convert-to-task-dialog';
import { CommentReplyDialog, type CommentReplyOutcome, type ReplyView } from '@/components/content/comment-reply-dialog';
import { formatViewerScheduledAt, formatScheduledAt } from '@/lib/schedule-format';
import { GenerationBudgetIndicator, majorToMinor, type GenerationBudgetCurrency, type GenerationBudgetState } from '@/components/content/generation-budget-indicator';
import { GenerationBudgetExceededBanner } from '@/components/content/generation-budget-exceeded-banner';
import { ApiUsageBudgetExceededBanner } from '@/components/content/api-usage-budget-exceeded-banner';
import { ApiUsageBudgetIndicator, type ApiUsageBudgetState } from '@/components/content/api-usage-budget-indicator';
import { isSandboxChannelDraft, SandboxTestBadge } from '@/components/content/sandbox-test-badge';
import { RawDetailsToggle } from '@/components/content/raw-details-toggle';
import { notRetryableMessageKey, postPublicationRetry, PublicationRetryResultLine, withReload, type PublicationRetryResult, type ReloadOutcome } from '@/components/content/publication-retry';
import { ImageAttachmentList } from '@/components/content/image-attachment-list';
import { formatImageConvertedBadge } from '@/components/content/image-converted-badge';
// story #3483 — 3472 2부에서 이 페이지에 있던 위반 표시 로직을 공용으로 뺐다
// (site-posts 상세와 재사용, 동작 무변).
import {
  ContentRuleViolationList, ContentRuleSubmitBlockedReason, type ContentRuleViolation,
} from '@/components/content/content-rule-violation';
import { formatFileSize } from '@/components/docs/extensions/file-node';
import { useFlatHref } from '@/hooks/use-flat-href';
import { LONG_ROUTES } from '@/lib/bff-route-timeouts';
import { useViewerTimeZone } from '@/components/viewer-time-zone';
import { useTeamTimeZone } from '@/components/team-time-zone';

/**
 * story #3402(Phase1·마케팅운영, AC5/AC6·doc §3-1) — 채널 포스트 편집·상신(와이어프레임
 * T3·T4). site-posts 편집(content/[draftId]/page.tsx)과 계약 자체가 다르다 — 채널 포스트
 * 모델엔 title·summary·tags·body_md가 없고 `text`·`link_url`뿐이다(backend/app/routers/
 * channel_posts.py 실측). 이 조각은 편집+상신까지만 — 게이트/발행 상태 표시(승인 카드)는
 * story #3402 ④에서, 발행 자체(T7/T9)는 PR2에서 배선한다.
 *
 * AC6 — 글자 수는 channelTextLength(코드포인트, 서버 len()과 동일 단위)로 세고, 어댑터
 * 선언 한도(channel-connections의 max_text_length)를 넘으면 상신 자체를 막는다. 한도
 * 미선언(null)이면 "한도 미확認"으로 두되 상신은 막지 않는다(모르는 것을 근거로 사람을
 * 막지 않는다, doc §3-1).
 */

interface ChannelPostDraftDetail {
  draft_id: string;
  work_item_id: string;
  channel: string;
  connection_id: string;
  // story #3614(AC2) — draft|withdrawn. 「폐기됨」 배지 판정.
  draft_status: string;
  // story #3614 CHANGES(유나 재판정, 페드루 PO 채택 2026-09-07) — 이웃 can_unpublish와
  // 동형: 서버가 (원저자 또는 org owner/admin) ∧ 미발행 ∧ 미폐기를 전부 계산해 낸다.
  // FE는 이 값만 보고 버튼을 그린다 — org_id/author 비교를 FE가 직접 하지 않는다.
  can_withdraw?: boolean;
  current_version: number;
  // story #3402 ④ — 단건 GET(story #3403)이 목록 항목(ChannelPostDraftListItem, #3394)과
  // 같은 shape를 준다 — 승인 카드가 필요로 하는 게이트 신호도 이미 여기 실려 있다.
  gate_status?: string | null;
  reapproval_required?: boolean | null;
  sealed_content_sha256?: string | null;
  body_sha256?: string;
  // story #3402 PR2(T7/T9) — 발행 상태. publication_status/error_code는 "최신 버전"
  // 기준, published_at/permalink/external_id는 "가장 최근 published" 기준(두 조인 축이
  // 다른 이유는 #3394 AC2 서비스 docstring 참고 — 편집→재승인 사이에도 과거 발행 이력이
  // 살아있어야 한다).
  publication_status?: ChannelPublicationStatus | null;
  permalink?: string | null;
  external_id?: string | null;
  error_code?: string | null;
  published_at?: string | null;
  published_body_sha256?: string | null;
  // story #3426(BE #3419/#3415, PR#3773) — 예약·재시도 상태. command_status는 최신
  // publication_command의 상태(pending/blocked/dead_letter면 「예약 취소」 버튼 대상 —
  // §17-10 정본). scheduled_at은 gate.sealed_scheduled_at(승인된 예약 시각, command의
  // scheduled_at 스냅샷과 다르다 — 재승인 뒤 갱신된다).
  command_status?: string | null;
  command_reason_code?: string | null;
  // story #4336(PO 조건 2) — 워커의 공급자 호출 전 검사가 걸렸을 때 즉시 발행 422와 같은 오류 본문(없으면 null).
  command_failure_detail?: Record<string, unknown> | null;
  // story #3815(배포 82 라이브 회차 실 결함) — command_reason_code==='YOUTUBE_QUOTA_
  // EXCEEDED'일 때만 채워진다.
  command_reason_reset_at?: string | null;
  // story f061c1a3(BE 0e960006) — 재시도 BFF가 붙일 대상 command. 목록/단건 응답
  // (ChannelPostDraftListItem)이 이미 낸다 — command 자체가 없으면 null.
  command_id?: string | null;
  // story #4290 — 사람이 지금 «다시 시도»할 수 있는가(서버 한 판정 `human_retryable` · 재시도 엔드포인트와 같은 값). 배지 버튼 · 404 뒤 결과
  // 줄이 이 값만 본다.
  command_retryable?: boolean;
  // story #3499(PO 確定 2026-09-05) — 최신 ChannelPublication.id(BE #3844 조각4 의존,
  // 이 PR 작성 시점 미착지 — additive, 없으면 undefined). command_id(PublicationCommand
  // 축)와 다른 테이블이라 혼동 금지.
  publication_id?: string | null;
  // story #3815(PR4, 페드루 PO 決定 2026-09-12 14:59Z) — BE 갭(channel_publications.
  // privacy_locked이 어느 draft 응답에도 노출 안 됨, 그라운딩 중 발견) — 디디 소 PR이
  // 이 필드를 draft 목록/단건 응답에 노출하면 그 이름을 여기로 맞춘다(임시 이름,
  // 필드가 생기면 즉시 전환). 지금은 항상 undefined — 아래 배지 판정은 이 필드가
  // 있으면 우선(발행물 단위 역사적 사실), 없으면 연결 레벨 현재값으로 대리한다.
  publication_privacy_locked?: boolean | null;
  scheduled_at?: string | null;
  // story #3428(BE 620beefc·PR#3776, §17-14/§17-15) — 최신 버전에 이미지가 붙어 있으면
  // 그 「나가는 파생본」 공개 URL(카드 썸네일)과 원본/최종 width·bytes(배지 문구 조립
  // 재료). 없으면 전부 null. processing_kind='awaiting_container'는 command_status=
  // pending ∧ publication_status=container_created를 서버가 이미 파생한 값 — 화면이
  // 두 필드를 다시 조합판정하지 않는다.
  thumbnail_url?: string | null;
  image_original_width?: number | null;
  image_original_bytes?: number | null;
  image_final_width?: number | null;
  image_final_bytes?: number | null;
  image_was_converted?: boolean | null;
  // story #3556(Phase2·FE, BE #3554 후속·페드루 PO 確定 2026-09-06) — 이 draft에
  // 첨부된 릴스 영상의 재생 가능한 공개 URL(additive). thumbnail_url(#3554 설계상
  // 커버 프레임 그 자체)과 별개 — 승인 카드가 이 값이 있으면 <video controls
  // poster={thumbnail_url}>, 없으면 기존처럼 썸네일만 그린다. 없으면 null(영상
  // 미첨부 또는 BE 미착지 — 둘 다 화면 동작 동일, fail-closed).
  video_url?: string | null;
  // story #3590(Phase2·BE→FE·소형, 페드루 PO 確定 2026-09-06, BE #3944 additive) —
  // video_url과 동형 관례(단건 전용). ChannelPostVideoResponse(confirm 응답)와
  // 정확히 같은 필드명·타입 — formatVideoMetaLine이 재로드에서도 같은 문장을
  // 낸다. video_row 없으면 null.
  video_meta?: { duration_seconds: number; width: number; height: number; codec: string; original_bytes: number } | null;
  // story #3422 B3(페드루 PO, 2026-09-04 13:14Z) — 실패 배지(FailureActionBadge)가 이
  // 화면에 mount 안 된 채로 남아 있던 갭. 단건 GET(ChannelPostDraftListItem과 동형
  // shape, backend/app/routers/channel_posts.py)이 이미 내는 필드.
  failure_kind?: string | null;
  next_retry_at?: string | null;
  processing_kind?: string | null;
  // story 15e481ce(#3453 AC2, 3437 위) — 이 채널 변형이 파생된 원문(site-posts draft
  // id). 없으면 null(소스 없는 단독 채널 초안, 정상값 — 유나 §14-3 "null이 정상값").
  source_content_item_id?: string | null;
  // story #3457 후속(BE #3817 착지분) — 원문 제목(배치조회, 이 필드 하나로 별도 왕복
  // 제거). source_content_item_id가 null이면 이것도 항상 null.
  source_title?: string | null;
  // 이 변형이 파생된 시점의 원문 latest version.id(버전 축, 초안 생성 시 고정).
  source_site_post_version_id?: string | null;
  // 원문의 지금 latest version.id(배치조회, 매 응답마다 최신값).
  source_current_site_post_version_id?: string | null;
  // story #3453 AC3 후속(페드루 PO 確定 2026-09-05) — 위 두 값의 비교 판정을 서버가
  // 한 곳에서 낸다(FE가 직접 비교하지 않는다 — id 비교식은 서버 전용, 이 필드만 본다).
  // true=원문이 파생 이후 개정됨 · false=안 바뀜 · null=모른다(레거시 파생분).
  source_changed?: boolean | null;
  // story #3514(BE 신설, PO 確定 2026-09-05) — lint-on-read. 단건 GET(이미 이 화면이
  // 로드 시 부르는 자리)에 규칙 위반 목록을 얹는다 — 저장/상신 응답과 같은 shape,
  // 계약 없으면(BE 미착지) undefined → 화면은 아무것도 지어내지 않는다.
  violations?: ContentRuleViolation[];
  // story #3808(Phase3·3-3 PR5b-2, 페드루 PO 確定 2026-09-12) — X 스레드(N세그먼트)
  // 부분 실패 상태. 세그먼트 2개 미만(스레드 아님)이면 null. 있으면 sequence
  // 오름차순, 시도 안 한 세그먼트(k+1..N)는 배열에 아예 없다(지어내지 않는다).
  thread_segments?: { sequence: number; status: string; external_id: string | null; permalink: string | null; error_code: string | null }[] | null;
}

interface ChannelPostVersion {
  version_id: string;
  version: number;
  draft_id: string;
  text: string;
  link_url: string | null;
  body_sha256: string;
  author_kind: 'agent' | 'human';
  created_at: string;
  tagged_link_preview: string | null;
  // story #3679(3656 후속) — BE additive(ChannelPostVersionHistoryItem). null=미태깅
  // (insights-board group-rows와 같은 낱말 「미분류」로 표시 — docs 네임스페이스 재사용,
  // 새 낱말 0).
  hook_key: string | null;
  // story #3808(Phase3·3-3 PR5b-2, 페드루 PO 確定 2026-09-12) — 이 버전의 스레드
  // 이어쓰기 목록(있으면 {thread: string[]}). 없으면 null(스레드 아님).
  // story #3815(Phase3·3-5 PR4, 페드루 PO 正정 2026-09-12 13:26Z) — YouTube 구조화
  // 메타데이터는 channel_payload «최상위»에 thread와 같은 층으로 얹는다(중첩 객체
  // 아님) — BE 4225 `_validate_youtube_metadata`/`resolve_youtube_privacy_lock`이
  // 최상위 키를 그대로 읽는다. 키 이름도 camelCase(BE가 이 계약만 그렇게 받는다 —
  // 다른 곳의 snake_case 관례와 다른 예외). description(본문 챕터 등)은 기존 text
  // 필드를 그대로 쓴다 — 여기 안 실린다.
  channel_payload: {
    thread?: string[];
    title?: string;
    tags?: string[];
    categoryId?: string | null;
    privacyStatus?: 'public' | 'unlisted' | 'private';
  } | null;
}

// story #3550(Phase2·풀스택, BE 2/2 #3910 계약, 페드루 PO 確定 2026-09-06) — 캐러셀
// N장 목록 응답(position 순). image_id가 삭제(`DELETE .../assets/{image_id}`)·재정렬
// (`POST .../assets/reorder`의 image_ids)의 대상 키다.
interface ChannelPostImageResponse {
  image_id: string;
  draft_id: string;
  version_id: string;
  version: number;
  original_width: number;
  original_height: number;
  original_bytes: number;
  final_width: number;
  final_height: number;
  final_bytes: number;
  was_converted: boolean;
  image_url: string | null;
  position: number;
}

interface ChannelConnectionInfo {
  id: string;
  // story #3671(3661 클래스 잔여, 페드루 PO 確定 2026-09-07) — channelConnectionIdentityLabel
  // (lib/channel-label.ts)이 폴백 문구를 짓는 데 필요(BE 응답엔 원래 있던 필드, 이 인터페이스가
  // 안 읽고 있었을 뿐).
  channel: string;
  max_text_length: number | null;
  // story #3402 ④(AC9) — 나가는 계정을 승인 카드에 적는다. 없으면 account_id로 폴백
  // (지어내지 않는다, doc §3-4).
  account_label: string | null;
  account_id: string;
  // story #3426(BE #3419) — 「회수」 판정값. FE는 이 값 하나로 버튼을 그리거나 안 그린다
  // (scopes 원본을 다시 판정하지 않는다 — BE 단일 판정 지점, 그라운딩 확認). true면
  // unpublish_blocked_reason은 항상 null.
  can_unpublish: boolean;
  unpublish_blocked_reason: 'unsupported' | 'scope_insufficient' | null;
  // story #3458(유나 4회차 2차 발견) — can_unpublish는 어댑터 «성질»(unsupported·
  // scope_insufficient)만 판정하고 연결 «상태»(토큰 만료 등)는 안 본다. 정본 3653a18c
  // §3 "자격·범위·토큰 상태 셋 다 서야 초록" 중 토큰 조각이 이 필드다.
  status: 'active' | 'expired' | 'revoked' | 'error';
  // story #3428(BE 620beefc·PR#3776) — 이 연결(채널)의 이미지 규격 선언(어댑터 성질,
  // 하드코딩 금지 축 그대로 — T3-M 규격 태그 재료). image_max_count<=0이면 이 채널은
  // 이미지 미지원(§17-16 — 첨부 칸 자체를 그리지 않는다).
  image_formats: string[];
  image_max_bytes: number;
  image_aspect_max: number;
  // story #3530(BE #3872이 어댑터·검증엔 이미 선언했으나 연결 응답엔 없던 갭) —
  // 0=하한 미선언(§17-16 반대 방향, 1:∞로 뒤집지 않는다).
  image_aspect_min: number;
  image_width_min: number;
  image_width_max: number;
  image_color_space: string;
  image_max_count: number;
  // story #3538(BE #3886, PO 確定 2026-09-06) — image_max_count>0("지원")과 다른
  // 축: "필수"(이미지 0장이면 상신 자체가 422로 막힘, 예: Instagram). §17-16⑤
  // 사유 사슬 렌더 조건 재료.
  image_required: boolean;
  // story #3556(Phase2·FE, BE #3554/#3911 어댑터 선언 → 연결 응답 additive, 페드루
  // PO 確定 2026-09-06) — 릴스 영상 규격(image_*와 동형 관례, 하드코딩 금지 축).
  // video_max_bytes<=0이면 이 채널은 영상 미지원(§17-16과 동형 — 첨부 칸 자체를
  // 안 그린다).
  video_max_bytes: number;
  video_max_seconds: number;
  video_min_seconds: number;
  video_aspect_target: number;
  video_aspect_tolerance: number;
  video_codecs: string[];
  // story #3808(Phase3·3-3 PR5b-2, 페드루 PO 確定 2026-09-12) — 스레드(연속 게시)
  // 이어쓰기 세그먼트 상한(image_max_count와 동형 관례, 하드코딩 금지 축). 0=이
  // 채널은 스레드 이어쓰기 미지원(편집기가 「스레드 이어쓰기」 목록 UI 자체를
  // 안 그린다).
  thread_max_segments: number;
  // story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — image_required와
  // 동형 관례(영상 필수 채널=YouTube, 하드코딩 금지 축 그대로).
  video_required: boolean;
  // story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — 이 채널이 제목·태그·
  // 카테고리·공개범위 같은 구조화 메타데이터를 받는지(어댑터 성질, thread_max_
  // segments와 동형 — 0/false=이 채널은 이 필드 블록 자체가 없다).
  youtube_metadata_required: boolean;
  // story #3815(Phase3·3-5 PR4, 페드루 PO 決定②) — 플랫폼(Sprintable 자체 OAuth 앱)의
  // YouTube API 감사가 아직 안 끝나 모든 업로드가 강제로 비공개인 상태(고객·연결
  // 무관 — 앱 전체 축). true면 공개범위 select가 비활성 + 안내 문구.
  privacy_locked: boolean;
}

// story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — YouTube Data API 주요
// videoCategory ID(그라운딩 — 「지역별 차이 미확認」, 값 자체는 YouTube 공개
// videoCategories 나열에서 흔히 보이는 주요 15개 — 지어내지 않되 전수는 아니다).
// labelKey는 i18n 카탈로그로 뽑는다(하드코딩 한글 0).
const YOUTUBE_CATEGORY_IDS: { id: string; labelKey: string }[] = [
  { id: '1', labelKey: 'channelPostsYoutubeCategoryFilmAnimation' },
  { id: '2', labelKey: 'channelPostsYoutubeCategoryAutos' },
  { id: '10', labelKey: 'channelPostsYoutubeCategoryMusic' },
  { id: '15', labelKey: 'channelPostsYoutubeCategoryPets' },
  { id: '17', labelKey: 'channelPostsYoutubeCategorySports' },
  { id: '19', labelKey: 'channelPostsYoutubeCategoryTravel' },
  { id: '20', labelKey: 'channelPostsYoutubeCategoryGaming' },
  { id: '22', labelKey: 'channelPostsYoutubeCategoryPeopleBlogs' },
  { id: '23', labelKey: 'channelPostsYoutubeCategoryComedy' },
  { id: '24', labelKey: 'channelPostsYoutubeCategoryEntertainment' },
  { id: '25', labelKey: 'channelPostsYoutubeCategoryNewsPolitics' },
  { id: '26', labelKey: 'channelPostsYoutubeCategoryHowtoStyle' },
  { id: '27', labelKey: 'channelPostsYoutubeCategoryEducation' },
  { id: '28', labelKey: 'channelPostsYoutubeCategoryScienceTech' },
  { id: '29', labelKey: 'channelPostsYoutubeCategoryNonprofits' },
];

// story #3556(Phase2·FE, BE #3554/#3911 계약, 페드루 PO 確定 2026-09-06) — 영상
// confirm 응답(channel_posts.py::ChannelPostVideoResponse). 규격 검증에 실제로 쓰인
// 값(duration_seconds·width/height·codec)을 그대로 실어 FE가 배지를 조립한다
// (image_row와 동형 원칙 — 서버가 문구를 짓지 않고 값만 낸다).
interface ChannelPostVideoResponse {
  video_id: string;
  draft_id: string;
  version_id: string;
  version: number;
  duration_seconds: number;
  width: number;
  height: number;
  codec: string;
  original_bytes: number;
  video_url: string | null;
}

// story #3402 ④(AC7) — 한도 잔량은 조회값이고 조회 실패도 상태다. success=false는
// "0"이 아니라 "못 쟀다"를 뜻한다(§3-2 "모른다를 다르다로 접지 않는다") — 발행 버튼을
// 막는 근거로 쓰지 않는다(이 화면엔 발행 버튼 자체가 없다, PR2 몫).
type PublishingLimitState =
  | { status: 'loading' }
  | { status: 'ok'; quotaUsage: number; quotaTotal: number; checkedAt: string }
  | { status: 'failed' };

// N(페드루 PO, 2026-09-04 13:27Z·유나 지적) — 바이트 크기는 항상 MB로 나누던 자체
// formatMegabytes가 1MB 미만 값을 "0.0MB"로 뭉개(변환 결과가 사라진 것처럼 읽힘) 재구현
// 금지 규율(lib/storage/format.ts 헤더 주석 "파일 크기 포맷은 재구현 금지 → formatFileSize
// (file-node.tsx) 재사용")까지 어기고 있었다. 그 헬퍼로 교체 — B/KB/MB 자동 스케일.

// story #3530(유나 §17-16④, PO 確定 2026-09-06) — 규격 태그의 비율 경계 표기.
// 지금 태그 형(「비율 최대 {n}:1」)을 그대로 늘린다: ≥1이면 "{n}:1", <1이면
// "1:{1/값}"(소수 둘째 자리, 끝 0 제거 — 4:5 같은 홍보 표기를 흉내 X). toFixed(2)로
// 부동소수 오차(1/0.1===9.999999999999998 등)를 흡수한 뒤 자른다.
function formatAspectBound(value: number): string {
  if (value >= 1) return `${trimTrailingZero(value)}:1`;
  return `1:${trimTrailingZero(1 / value)}`;
}
function trimTrailingZero(n: number): string {
  return n.toFixed(2).replace(/\.?0+$/, '');
}

// story #3556(§17-23②, 유나 確定 2026-09-06·PR#3917 조건 1 정정) — 릴스 코덱
// 규격 태그. fourcc 관례는 소문자라 조회 키도 소문자만 둔다(대문자 이중 키
// 불요 — `c.toLowerCase()`로 조회). 모르는 값은 원문 그대로(대문자화하지
// 않는다 — 이름을 지어내지 않는다, vp09 같은 값이 VP09로 둔갑하지 않게).
// 어댑터가 같은 코덱의 두 표기(avc1·h264)를 선언할 수 있어 변환 뒤 중복
// 제거하되 선언 순서는 유지한다.
const VIDEO_CODEC_LABELS: Record<string, string> = {
  avc1: 'H.264', avc3: 'H.264', h264: 'H.264',
  hvc1: 'HEVC', hev1: 'HEVC', hevc: 'HEVC', h265: 'HEVC',
};
function formatVideoCodecs(codecs: string[]): string {
  const labels = codecs.map((c) => VIDEO_CODEC_LABELS[c.toLowerCase()] ?? c);
  return [...new Set(labels)].join('/');
}

// story #3556(§17-23②, 유나 確定 2026-09-06) — 릴스 비율 규격 태그. 이름 있는
// 비율(9:16 등)은 이름으로, 없으면 §17-16④ 일반 표기(formatAspectBound)로 폴백.
// 부동소수 오차를 두고 비교한다(===0.5625가 아니라 근사).
const VIDEO_ASPECT_NAMES: [number, string][] = [
  [0.5625, '9:16'], [0.8, '4:5'], [1.0, '1:1'], [1.7778, '16:9'],
];
function formatVideoAspectRatio(target: number): string {
  const named = VIDEO_ASPECT_NAMES.find(([v]) => Math.abs(v - target) < 0.001);
  return named ? named[1] : formatAspectBound(target);
}

// story #3556(§17-23⑤-1, 유나 確定 2026-09-06 06:03Z) — 업로드 직후 메타 한 줄
// (라벨 없음, 값이 자기 정체를 짐). 순서=길이·해상도·코덱·용량("무엇이 붙었나"
// 순서 — 규격 태그와 다르다). 각 조각은 없으면(=0/빈값) 빼고 `·`로 잇는다·넷 다
// 없으면 줄 자체를 안 그린다(호출부가 null 판정).
function trimTrailingZeroOneDecimal(n: number): string {
  return n.toFixed(1).replace(/\.0$/, '');
}

// story #3815 PR4 CHANGES(페드루 PO 決定 2026-09-12 15:17Z) — video_max_bytes가
// GB대(YouTube 2GB 등)에 닿으면 formatFileSize(MB 상한, "파일 크기 포맷 재구현
// 금지" 규율의 재사용 대상)가 "2048.0 MB"로 어색하게 뜬다. GB 경계를 넘을 때만
// GB로 전환+끝수 0 제거("2.0 GB"가 아니라 "2 GB") — MB 이하 기존 표기는 그대로
// (formatFileSize 그대로 재사용, 회귀 0).
function formatVideoMaxBytesSpec(bytes: number): string {
  if (bytes < 1024 * 1024 * 1024) return formatFileSize(bytes);
  return `${trimTrailingZeroOneDecimal(bytes / (1024 * 1024 * 1024))} GB`;
}

// story #3815 PR4 CHANGES 3(페드루 PO 決定 2026-09-12 15:29Z) — 「1~43200초」
// 원시 초는 사람이 안 읽는다. minSeconds<=1(실 하한 없음 — YouTube 등)이면
// 범위 대신 「최대 {사람 단위}」 하나로: ≥3600초=시간·60~3599초=분·그 밑=초.
// minSeconds가 실 제약(threads 3초 등)이면 범위 그대로 원시 초(회귀 0 —
// 「3~90초」가 90을 "1.5분"으로 바꾸지 않는다, 하한이 실 제약인 채널은 범위
// 자체가 사람에게 이미 익숙한 짧은 초 단위라 굳이 안 바꾼다는 PO 明示).
function formatVideoDurationBound(seconds: number, t: (key: string, values?: Record<string, string | number>) => string): string {
  if (seconds >= 3600) return t('channelPostsVideoSpecDurationHours', { n: trimTrailingZeroOneDecimal(seconds / 3600) });
  if (seconds >= 60) return t('channelPostsVideoSpecDurationMinutes', { n: trimTrailingZeroOneDecimal(seconds / 60) });
  return t('channelPostsVideoSpecDurationSeconds', { n: seconds });
}
function formatVideoDurationSpec(
  minSeconds: number, maxSeconds: number, t: (key: string, values?: Record<string, string | number>) => string,
): string {
  if (minSeconds <= 1) return t('channelPostsVideoSpecDurationMax', { duration: formatVideoDurationBound(maxSeconds, t) });
  return t('channelPostsVideoSpecDurationRange', { minSeconds, maxSeconds });
}
function formatVideoMetaLine(
  v: { durationSeconds?: number; width?: number; height?: number; codec?: string; originalBytes?: number },
  t: (key: string, values?: Record<string, string | number>) => string,
): string | null {
  // story #3560(후속 정리, 페드루 PO 確定 2026-09-06 — 3556 본문 예고) — `!== 0` 판정은
  // 죽은 조건이었다(channel_post_videos.py 실측: confirm 성공한 영상은 width/height가
  // 0 이하면 즉시 파싱 실패 422·duration도 video_min_seconds 미만이면 422라 0이 될
  // 경로 자체가 없다 — original_bytes도 실 업로드 파일이라 0 불가). typeof 검사만으로
  // 충분해 남겨 두면 §3-2 "모른다≠0" 규율을 다음 사람이 오독할 소지만 있었다(동작 무변).
  const parts: string[] = [];
  if (typeof v.durationSeconds === 'number') {
    parts.push(t('channelPostsVideoMetaDuration', { n: trimTrailingZeroOneDecimal(v.durationSeconds) }));
  }
  if (typeof v.width === 'number' && typeof v.height === 'number') {
    parts.push(`${v.width}×${v.height}`);
  }
  if (v.codec) parts.push(formatVideoCodecs([v.codec]));
  if (typeof v.originalBytes === 'number') parts.push(formatFileSize(v.originalBytes));
  return parts.length > 0 ? parts.join(' · ') : null;
}

// story #3428(T3-M·§13 3요소: 무엇이·얼마까지·지금 얼마) — CHANNEL_IMAGE_* 422/413의
// 부가 필드를 사람 말로 조립한다. api-error.ts는 labelKey를 일부러 비워 뒀다(kind별로
// 실리는 필드 집합이 달라 화면이 조립해야 한다 — CHANNEL_TEXT_TOO_LONG과 동형 관례).
function describeChannelImageError(info: SitePostApiErrorInfo, t: (key: string, values?: Record<string, string | number>) => string): string {
  switch (info.kind) {
    case 'image_unsupported_format':
      return t('channelPostsImageUnsupportedFormat', {
        contentType: info.imageContentType ?? '',
        allowed: (info.imageAllowedFormats ?? []).join(', '),
      });
    case 'image_too_large':
      return t('channelPostsImageTooLarge', {
        maxBytes: typeof info.imageMaxBytes === 'number' ? formatFileSize(info.imageMaxBytes) : '',
        sizeBytes: typeof info.imageSizeBytes === 'number' ? formatFileSize(info.imageSizeBytes) : '',
      });
    case 'image_aspect_ratio_exceeded':
      // story #3530 REQUIRED 2(유나 Design 변경요청 3건, PO 채택 2026-09-06) —
      // ① 이 갈래도 formatAspectBound로(전엔 toFixed(1)라 IG 1.91이 「1.9」로 태그
      // 「1.91:1」과 다른 수였다). ③ Threads류(min=0, 정규화 비율이라 방향을 모른다)는
      // 방향 있는 문구("가로가 너무 깁니다" 류) 금지 — 값을 아는 하한 갈래만 방향을
      // 말한다(too_narrow의 "세로가 너무 깁니다.").
      return t('channelPostsImageAspectRatioExceeded', {
        maxAspectRatio: typeof info.imageMaxAspectRatio === 'number' ? formatAspectBound(info.imageMaxAspectRatio) : '',
        aspectRatio: typeof info.imageAspectRatio === 'number' ? formatAspectBound(info.imageAspectRatio) : '',
      });
    case 'image_aspect_ratio_too_narrow':
      // story #3530 REQUIRED 1(PO 재대조 2026-09-06) — 하한 미달(세로가 너무 긴
      // 이미지). BE 필드명은 width_height_ratio/min_width_height_ratio(exceeded의
      // 정규화 aspect_ratio와 다른 값 — 섞지 않는다). 두 값 다 규격 태그와 같은
      // formatAspectBound로 — 태그가 「1:1.25」라고 말하는데 이 문장이 「0.8」이라고
      // 말하면 같은 수를 다른 형으로 두 번 지어내는 사고.
      return t('channelPostsImageAspectRatioTooNarrow', {
        minAspectRatio: typeof info.imageMinWidthHeightRatio === 'number' ? formatAspectBound(info.imageMinWidthHeightRatio) : '',
        aspectRatio: typeof info.imageWidthHeightRatio === 'number' ? formatAspectBound(info.imageWidthHeightRatio) : '',
      });
    case 'image_conversion_failed':
      return t('channelPostsImageConversionFailed', {
        maxBytes: typeof info.imageMaxBytes === 'number' ? formatFileSize(info.imageMaxBytes) : '',
        finalBytes: typeof info.imageFinalBytes === 'number' ? formatFileSize(info.imageFinalBytes) : '',
      });
    case 'image_animated_unsupported':
      return t('channelPostsImageAnimatedUnsupported', { frameCount: info.imageFrameCount ?? '' });
    // story #3586(BE #3933, 유나 §17-23 확定 2026-09-06 · PO 정정 — tolerance는
    // 절대오차지 퍼센트가 아니라 문장에 안 싣는다) — 방향(세로/가로) 문장 없음
    // (BE가 abs 한 갈래라 어느 쪽으로 벗어났는지 모른다). actual·target 둘 다
    // formatVideoAspectRatio(규격 태그 헬퍼, §17-23②)로 — 날 소수 금지.
    case 'cover_aspect_ratio_rejected':
      // 유나 CHANGES(PR#3940, §17-23 ⑤-1) — actual/target 둘 다 있을 때만 이
      // 문장. 하나라도 없으면 구멍 난 문장(「…입니다. …이어야 합니다.」) 대신
      // 아래 default(서버 message 일반 경로)로 떨어진다.
      if (typeof info.imageAspectRatio === 'number' && typeof info.coverAspectTarget === 'number') {
        return t('channelPostsVideoCoverAspectRatioRejected', {
          actual: formatVideoAspectRatio(info.imageAspectRatio),
          target: formatVideoAspectRatio(info.coverAspectTarget),
        });
      }
      return info.humanMessageKey ? t(info.humanMessageKey) : (info.humanMessageFallback || t('errorChannelImageUploadFailed'));
    default:
      return info.humanMessageKey ? t(info.humanMessageKey) : (info.humanMessageFallback || t('errorChannelImageUploadFailed'));
  }
}

// story #4305(유나 확정) — 멈춘(blocked) 사유별 발행 영역 줄 문장(blockedReason 한 판정의 세 갈래). 문장 키는 표 값으로 둔다(죽은 키 가드가
// 표 값을 소비로 읽는다 — 배지 사유 표와 같은 관례).
const BLOCKED_REASON_LINE_KEYS: Record<string, string> = {
  connection: 'channelPostsCommandInFlightReasonBlocked',
  paused: 'errorExternalPublishPaused',
  unknown: 'channelPostsCommandInFlightReasonBlockedUnknown',
};

// story #4336 — 워커가 발행하는 동안 초안을 다시 읽는 간격(워커는 1분마다 돈다).

export default function ChannelPostEditPage() {
  const teamTz = useTeamTimeZone(); // story #4443 PR3b — a promised time is the team's (the org's zone)
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  const { orgId, role } = useDashboardContext();
  // story #4017(PO 확定 2026-09-17) — 아래 4곳의 「연결 화면」 링크를 목적지 모듈로.
  const connectRulesHref = useConnectRulesHref('/organization/channels');
  const params = useParams();
  const draftId = String(params.draftId);
  const t = useTranslations('content');
  const channelLabel = useChannelLabel();
  // story #3679 — 훅 미태깅 라벨은 새 낱말을 안 만들고 insights-board가 이미 재사용
  // 중인 docs 네임스페이스 키(indexCategoryUncategorized, 「미분류」)를 그대로 쓴다
  // (같은 사실=같은 낱말, 유나 §3656 확定과 동형).
  const tDocs = useTranslations('docs');
  // story #3641(유나 전수·PO 채택) — 확認 다이얼로그 취소 버튼: 버릴 게 있으면 「취소」,
  // 이미 끝났으면 「닫기」. 재시도/회수 확認은 취소하면 "그 시도 자체를 버리는" 것이라
  // 「취소」가 맞다(형제 발행 취소 확認·:1351이 이미 「취소」인데 재시도/회수만 어긋나
  // 있었다).
  const tc = useTranslations('common');
  const locale = useLocale();

  const [draft, setDraft] = useState<ChannelPostDraftDetail | null>(null);
  // story #3815(페드루 PO CHANGES 2, 2026-09-12 17:58Z) — 훅은 아래 `if (loading)
  // return`보다 반드시 위(훅 규칙 — 조건부 return 뒤엔 훅을 못 둔다). 「이어서
  // 발행」(partialSuccess CTA)과 실패 배지의 「다시 시도」가 같은 게이트를
  // 공유한다(failure-action-badge.tsx와 동형 훅 재사용) — reason_reset_at이
  // 미래면 둘 다 눌러도 100% 다시 실패할 게 확定이라 헛수고를 약속하지 않는다.
  // reason_code 무관(코드-agnostic, steer②와 동일 축).
  const reasonResetPassed = useResetPassed(draft?.command_reason_reset_at);
  // story #3808(CHANGES 2, 페드루 PO 지적 2026-09-12 19:05Z) — 위와 같은 훅-순수성
  // 규율(조건부 return 앞)·같은 「지났는가」 게이트를 scheduled_at에도 재사용한다.
  // 예약 시각이 «지난 뒤»(워커가 이미 시도해 백오프 국면으로 넘어간 뒤)엔 draft.
  // scheduled_at 자체는 여전히 non-null로 남으므로(재승인 전까진 안 바뀐다) 존재
  // 여부만 보면 이 국면도 계속 잠근다 — BE의 「scheduled_at이 **미래**」 축과
  // 어긋나는 재발 클래스. 미래 여부로 정확히 맞춘다.
  const scheduledAtPassed = useResetPassed(draft?.scheduled_at);
  // story #3499 — draft.publication_id는 BE #3844 조각4 의존(additive, 미착지).
  const [insightSnapshots, setInsightSnapshots] = useState<InsightSnapshot[]>([]);
  useEffect(() => {
    if (!orgId || !draft?.publication_id) { setInsightSnapshots([]); return; }
    let cancelled = false;
    fetchWithAuth(`/api/organizations/${orgId}/publications/${draft.publication_id}/insights`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (!cancelled) setInsightSnapshots(Array.isArray(body?.data) ? body.data : []); })
      .catch(() => { if (!cancelled) setInsightSnapshots([]); });
    return () => { cancelled = true; };
  }, [orgId, draft?.publication_id]);
  // story #3517(Phase2·FE, BE #3865 조각①, §22-2 삽입 지점 그라운딩) — 발행됨 오버레이
  // 안, InsightSnapshotBlock과 같은 조건(draft.publication_id 있을 때만)·같은 왕복
  // 패턴(insights 미러). 부수 데이터(§16-7 2부 원칙 그대로 — 3514/#3864 선례) — reject
  // 시에도 'error' 얼굴로 안전 착지, 화면 전체를 막지 않는다.
  const [commentsFace, setCommentsFace] = useState<CommentsFace>({ kind: 'uncollected' });
  const loadComments = useCallback(() => {
    if (!orgId || !draft?.publication_id) { setCommentsFace({ kind: 'uncollected' }); return; }
    let cancelled = false;
    fetchWithAuth(`/api/organizations/${orgId}/publications/${draft.publication_id}/comments`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (cancelled) return;
        const data = (body?.data ?? null) as RawCommentsResponse | null;
        if (!data) { setCommentsFace({ kind: 'error' }); return; }
        setCommentsFace(deriveCommentsFace(data));
      })
      .catch(() => { if (!cancelled) setCommentsFace({ kind: 'error' }); });
    return () => { cancelled = true; };
  }, [orgId, draft?.publication_id]);
  useEffect(() => loadComments(), [loadComments]);
  // 까디르 codex 4634 P2 — 댓글 답변 «다시 보내기» 뒤 다시 읽기 전용: 실패하면 지금 목록을 **그대로 두고** false(loadComments는 실패면
  // 목록 자리를 오류 면으로 바꾼다 — 첫 로드 동작 그대로 · 여기서만 이전 상태 유지).
  // story #4290 — 재시도한 답변 명령(replyCommandId)을 주면 다시 읽은 목록에서 그 명령의 서버 판정(`command_retryable`)도 돌려준다.
  const refreshCommentsAfterRetry = useCallback(async (replyCommandId?: string): Promise<ReloadOutcome> => {
    if (!orgId || !draft?.publication_id) return false;
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/publications/${draft.publication_id}/comments`);
      if (!res.ok) return false;
      const body = await res.json().catch(() => null);
      const data = (body?.data ?? null) as RawCommentsResponse | null;
      if (!data) return false;
      setCommentsFace(deriveCommentsFace(data));
      if (!replyCommandId) return true;
      const reloaded = data.comments.find((c) => c.reply?.command_id === replyCommandId)?.reply;
      return { retryable: reloaded?.command_retryable === true };
    } catch {
      return false;
    }
  }, [orgId, draft?.publication_id]);
  // story #3517(BE #3865 조각①, 유나 §22-10③) — 수동 재수집. 세 갈래로 가른다(전부
  // 뭉뚱그리면 429/422가 같은 취급을 받는다 — CommentsRefreshButton 주석 참고):
  // 429는 Retry-After 헤더를 그대로 읽어 초를 준다(지어내지 않는다, 없으면 null).
  // 422 COMMENT_COLLECTION_UNSUPPORTED는 전용 kind — 버튼이 스스로 접는다. 403
  // COMMENT_REFRESH_HUMAN_ONLY·502 등은 generic(서버 message 그대로).
  //
  // ⚠️구현 규율(유나 §22-10③, 403) — 이 함수는 반드시 사람이 버튼을 눌렀을 때만
  // 호출된다. 주기 폴링·마운트 시 자동 재수집을 절대 추가하지 않는다(에이전트
  // 경로로 계속 403이 누적되는 것을 막는다 — 이 규율은 CommentsRefreshButton의
  // onClick 배선 하나로 이미 지켜지고 있다, 여기 딴 곳에서 이 함수를 부르지 말 것).
  const handleCommentsRefresh = useCallback(async (): Promise<CommentsRefreshOutcome> => {
    if (!orgId || !draft?.publication_id) return { ok: false, kind: 'generic', message: t('commentsRefreshErrorGeneric') };
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/publications/${draft.publication_id}/comments/refresh`, {
        method: 'POST',
      });
      if (res.ok) {
        loadComments();
        return { ok: true };
      }
      if (res.status === 429) {
        const retryAfterHeader = res.headers.get('Retry-After');
        const retryAfterSeconds = retryAfterHeader !== null ? Number.parseInt(retryAfterHeader, 10) : null;
        return { ok: false, kind: 'rate_limited', retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : null };
      }
      // story #3601(디디 전수 표 2026-09-07) — BE 전역 봉투는 {data,error,meta}뿐이라
      // .detail은 항상 undefined였다(COMMENT_COLLECTION_UNSUPPORTED 분기 영구 사망).
      // .error를 1순위로, .detail은 무해한 방어적 폴백으로만 남긴다(detail을 변수로
      // 먼저 옮겨 읽는다 — body 뒤에 곧장 물음표 두 번으로 detail.code를 잇는 형이
      // 재발 방지 가드가 잡던 그 모양이었다. 그 가드(lint_fe_error_envelope_detail_
      // mismatch.py)는 story #3601로 은퇴했지만(2026-09-07, 잡던 패턴이 전체 0건으로
      // 수렴) 이 파일이 이미 안전한 형태를 유지할 이유 자체는 그대로다).
      const body = await res.json().catch(() => null) as { error?: { code?: string; message?: string }; detail?: { code?: string; message?: string }; message?: string } | null;
      const detail = body?.detail;
      if ((body?.error?.code ?? detail?.code) === 'COMMENT_COLLECTION_UNSUPPORTED') {
        return { ok: false, kind: 'unsupported' };
      }
      // story #3601(페드루 PO 追加 2026-09-07) — body?.message는 우리 봉투에 없는
      // 자리라 죽은 폴백이었다(추가 검증 없이 걷는다).
      const message = extractBackendErrorMessage(body, t) ?? t('commentsRefreshErrorGeneric');
      return { ok: false, kind: 'generic', message };
    } catch {
      return { ok: false, kind: 'generic', message: t('commentsRefreshErrorGeneric') };
    }
  }, [orgId, draft?.publication_id, loadComments, t]);
  // story #3517(BE #3867 조각②, PO 確定 2026-09-05) — 댓글 「스토리로 전환」·「답변」.
  const [convertToTaskComment, setConvertToTaskComment] = useState<CommentItem | null>(null);
  // story #3806(Phase3·3-2 PR5, 유나 §절 §1) — 「발행물에서 boost 요청 폼」. 트리거
  // 자리는 draft.publication_id 블록(InsightSnapshotBlock 곁, #3525 재대조 조건
  // 그대로) — BE는 publication.channel을 제한하지 않는다(그라운딩 확認, ads_boost.py
  // 미검사) 그대로 채널 무관 노출.
  const [boostDialogOpen, setBoostDialogOpen] = useState(false);
  const [replyComment, setReplyComment] = useState<CommentItem | null>(null);

  const handleConvertToTaskSubmit = useCallback(async (
    input: { title: string; note: string },
  ): Promise<{ ok: true; storyId: string } | { ok: false; errorMessage: string }> => {
    if (!orgId || !convertToTaskComment) return { ok: false, errorMessage: t('commentsActionErrorGeneric') };
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/comments/${convertToTaskComment.id}/follow-ups`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: input.title, note: input.note || null }),
      });
      const body = await res.json().catch(() => null) as { data?: { story_id?: string }; error?: { message?: string }; detail?: { message?: string }; message?: string } | null;
      if (!res.ok) {
        // story #3601 — extractBackendErrorMessage(.error 1순위)로 통일.
        return { ok: false, errorMessage: extractBackendErrorMessage(body, t) ?? t('commentsActionErrorGeneric') };
      }
      const storyId = body?.data?.story_id;
      if (!storyId) return { ok: false, errorMessage: t('commentsActionErrorGeneric') };
      return { ok: true, storyId };
    } catch {
      return { ok: false, errorMessage: t('commentsActionErrorGeneric') };
    }
  }, [orgId, convertToTaskComment, t]);

  const handleCreateReplyDraft = useCallback(async (replyText: string): Promise<CommentReplyOutcome> => {
    if (!orgId || !replyComment) return { ok: false, errorMessage: t('commentsActionErrorGeneric') };
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/comments/${replyComment.id}/replies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: replyText }),
      });
      const body = await res.json().catch(() => null) as {
        data?: ReplyView;
        // story #3596(페드루 PO 追加 2026-09-07, 그라운딩 실측) — 이 프록시는
        // BE 전역 HTTPException 핸들러(app/main.py http_exception_handler)의
        // {data:null,error:{...},meta:null} 봉투를 그대로 통과시킨다(proxyToFastapi
        // 주석 "Errors already enveloped by the BE global handler" — detail 키는
        // 존재한 적이 없다). 이 파일 다른 자리들도 story #3601에서 같은 근거로
        // extractBackendErrorMessage(.error 1순위)로 통일했다 — 여기 existingReplyId는
        // 그 헬퍼가 안 다루는 3596 전용 필드라 이 자리만 인라인으로 남는다.
        error?: { message?: string; existing_reply_id?: string };
        detail?: { message?: string };
        message?: string;
      } | null;
      if (!res.ok || !body?.data) {
        // 409(COMMENT_REPLY_DRAFT_ALREADY_OPEN)면 BE가 existing_reply_id를 같이
        // 준다(레이스: 이 다이얼로그를 열어 두고 있던 사이 다른 세션이 먼저 초안을
        // 만든 경우). 재시도로 우회하지 않고 그 초안 id를 그대로 넘겨 다이얼로그가
        // 이어가게 한다.
        return {
          ok: false,
          // story #3615 CHANGES-2(페드루 재확認) — 형제 4곳(:450/:473/:536/:561)과
          // 같은 형으로 통일: extractBackendErrorMessage(body, t) ?? generic 딱 둘.
          // CHANGES-1에서 헬퍼를 앞에 붙였지만 원문 폴백 셋(error.message 등)이 뒤에
          // 남아 있어, 헬퍼가 null인(user_message 없고 allowlist 밖) 코드에서는 여전히
          // 원문이 새는 구멍이었다(AC2 "원문 message는 어떤 분기에서도 사람 화면에 0"
          // 위반). existingReplyId(헬퍼가 안 다루는 #3596 전용 필드)만 별도로 뽑는다.
          errorMessage: extractBackendErrorMessage(body, t) ?? t('commentsActionErrorGeneric'),
          existingReplyId: body?.error?.existing_reply_id,
        };
      }
      return { ok: true, reply: body.data };
    } catch {
      return { ok: false, errorMessage: t('commentsActionErrorGeneric') };
    }
  }, [orgId, replyComment, t]);

  const handleSubmitReply = useCallback(async (replyId: string): Promise<CommentReplyOutcome> => {
    if (!orgId || !replyComment) return { ok: false, errorMessage: t('commentsActionErrorGeneric') };
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/comments/${replyComment.id}/replies/${replyId}/submit`, {
        method: 'POST',
      });
      const body = await res.json().catch(() => null) as { data?: ReplyView; error?: { message?: string }; detail?: { message?: string }; message?: string } | null;
      if (!res.ok || !body?.data) {
        // story #3601 — extractBackendErrorMessage(.error 1순위)로 통일.
        return { ok: false, errorMessage: extractBackendErrorMessage(body, t) ?? t('commentsActionErrorGeneric') };
      }
      return { ok: true, reply: body.data };
    } catch {
      return { ok: false, errorMessage: t('commentsActionErrorGeneric') };
    }
  }, [orgId, replyComment, t]);

  // story #3544(3517 조각③, 유나 §22-15) — dead_letter 답변을 다시 큐에 올린다.
  // content_kind 무관 공용 엔드포인트(story #3476)라 이 화면이 새 BE를 요구하지
  // 않는다(comment_reply도 org_id+command_id로만 조회하는 retry_dead_letter_
  // command의 그 command 중 하나일 뿐). 성공하면 loadComments()로 재조회 —
  // command.status가 즉시 'pending'으로 바뀌어도 reply.status는 다음 워커 tick이
  // 성공/재실패로 끝내야 'failed'에서 벗어난다(비동기 지연은 정상, 지어내지 않는다).
  const handleRetryReply = useCallback(async (
    comment: CommentItem,
  ): Promise<{ ok: true; notice?: string } | { ok: false; errorMessage: string }> => {
    if (!orgId || !comment.replyCommandId) return { ok: false, errorMessage: t('commentsActionErrorGeneric') };
    // story #4266 — 발행 재시도 확인 창들과 같은 공용 규칙(같은 엔드포인트): 404(재시도 대상 아님)는 서버 원문 대신 목록을 다시 읽고
    // 유나 문장 · 그 밖의 실패도 서버 원문 대신 로케일 문장. 이 자리는 확인 창 없이 줄 안에 보여 «창 뒤 오류»는 해당 없음.
    const replyCommandId = comment.replyCommandId;
    const result = await withReload(
      await postPublicationRetry(`/api/organizations/${orgId}/publication-commands/${replyCommandId}/retry`),
      () => refreshCommentsAfterRetry(replyCommandId),
    );
    // 다시 읽기 실패면 목록은 이전 그대로 · «다시 불러왔어요»라고 말하지 않고 «최신 상태는 불러오지 못했어요» 한 줄(유나 확정 조합).
    if (result.type === 'success') {
      return result.reloadFailed ? { ok: true, notice: t('publicationRetryReloadFailed') } : { ok: true };
    }
    if (result.type === 'not_retryable') {
      return {
        ok: false,
        // story #4290 — 다시 읽은 답변 명령이 다시 시도 가능한 새 멈춤이면 유나 문장(«그 사이 다시 시도됐고…») · 글 상세와 같은 키.
        errorMessage: result.reloadFailed
          ? `${t('publicationRetryNotRetryable')} ${t('publicationRetryReloadFailed')}`
          : t(notRetryableMessageKey(result)),
      };
    }
    return { ok: false, errorMessage: result.messageKey ? t(result.messageKey) : t('channelPostsRetryFailed') };
  }, [orgId, refreshCommentsAfterRetry, t]);

  // story #3544 조각⑧(유나 §22-15 ⑧, PO 確定 2026-09-06) — voided(봉인 불일치)
  // 「다시 상신」 전용. 일반 「답변」(handleOpenReply)과 갈라 두는 이유: 이쪽만
  // 다이얼로그를 열기 전에 단건 GET으로 «지금 답변» 원문을 먼저 가져와야 한다
  // (BFF passthrough 기존 라우트 재사용, BE 신설 0). 「승인한 답변」과의 diff는
  // 만들지 않는다 — 원문 그 자체를 BE가 아직 안 실어서(additive 前) 지어낼 수
  // 없다(못 하는 것으로 명기).
  const [replyPrefillText, setReplyPrefillText] = useState<string | undefined>(undefined);
  // story #3544 후속⑨(유나 관찰, PO 確定 2026-09-06) — replyPrefillText가
  // undefined인 이유가 「일반 답변(새로 시작)이라 원래 빈 칸」인지 「다시 상신인데
  // 단건 GET이 실패했다」인지를 이 플래그로 가른다(둘 다 undefined라 그 필드
  // 하나로는 못 가른다).
  const [replyPrefillFetchFailed, setReplyPrefillFetchFailed] = useState(false);
  // story #3596(Phase2·FE, 페드루 PO 確定 2026-09-06→2026-09-07 수정, AC2·AC7·AC11) —
  // 「이어서 답변」이 여는 자리. comment.openReplyDraft.id로 상신까지 곧장
  // 간다(create를 다시 안 부른다 — create_comment_reply_draft가 409로 막는
  // 이유와 같은 축). 원문은 목록 GET 스냅샷(open_reply_draft.text)을 그대로
  // 안 쓴다(유나 지적·PO 決 2026-09-07) — 그 스냅샷은 버튼 갈래 판정에만
  // 쓰고, 열 때마다 단건 GET 1회로 다시 확인한다: 다른 탭·에이전트가 그 사이
  // 초안을 고쳤을 수 있고, 옛 텍스트를 그대로 상신하면 새 편집을 덮어쓴다
  // (409 가드는 "초안이 둘 생기는 것"만 막지 "옛 것으로 덮어쓰는 것"은 못
  // 막는다). 실패하면 commentsReplyDraftPrefillFetchFailed로 안전 폴백해도
  // 상신 자체는 그대로 간다(서버가 이미 갖고 있는 초안을 상신할 뿐이라 로컬
  // 표시 실패가 그 능력을 막지 않는다).
  const [continuingReplyDraft, setContinuingReplyDraft] = useState<{ id: string; text: string } | null>(null);
  const [continuingReplyDraftPrefillFetchFailed, setContinuingReplyDraftPrefillFetchFailed] = useState(false);
  // story #3544 조각⑧ 원문·story #3596(AC11) 재사용 — 단건 GET .../replies/{replyId}
  // 하나로 세 자리(voided 「다시 상신」·이어서 답변 직행·409 레이스 복구)를 같이 쓴다.
  const handleFetchReplyText = useCallback(async (commentId: string, replyId: string): Promise<string | undefined> => {
    if (!orgId) return undefined;
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/comments/${commentId}/replies/${replyId}`);
      const body = await res.json().catch(() => null) as { data?: ReplyView } | null;
      return res.ok ? (body?.data?.text ?? undefined) : undefined;
    } catch {
      return undefined;
    }
  }, [orgId]);
  const handleOpenReply = useCallback(async (comment: CommentItem) => {
    setReplyPrefillText(undefined);
    setReplyPrefillFetchFailed(false);
    if (comment.openReplyDraft) {
      const draftId = comment.openReplyDraft.id;
      const fresh = await handleFetchReplyText(comment.id, draftId);
      setContinuingReplyDraft({ id: draftId, text: fresh ?? '' });
      setContinuingReplyDraftPrefillFetchFailed(fresh === undefined);
    } else {
      setContinuingReplyDraft(null);
      setContinuingReplyDraftPrefillFetchFailed(false);
    }
    setReplyComment(comment);
  }, [handleFetchReplyText]);
  const handleResubmitReply = useCallback(async (comment: CommentItem) => {
    const prefill = comment.replyId ? await handleFetchReplyText(comment.id, comment.replyId) : undefined;
    // comment.replyId===null이면(있을 수 없는 자리지만) 원래 로직대로 실패로 친다
    // (「불러오다 실패」와 「원래 빈 칸」을 못 가르는 undefined 하나로 뭉치지 않는다).
    setReplyPrefillText(prefill);
    setReplyPrefillFetchFailed(prefill === undefined);
    setContinuingReplyDraft(null);
    setContinuingReplyDraftPrefillFetchFailed(false);
    setReplyComment(comment);
  }, [handleFetchReplyText]);
  const [versions, setVersions] = useState<ChannelPostVersion[]>([]);
  const [maxTextLength, setMaxTextLength] = useState<number | null | undefined>(undefined);
  // story #3402 ④(AC9) — account_label(없으면 account_id)로 나가는 계정을 승인 카드에
  // 적는다. undefined="아직 모른다"(연결 조회 전/실패) — accountId 자체가 없다는 뜻은
  // 아니다(그 값은 findConnection이 못 찾은 경우에만 undefined로 남는다).
  const [accountLabel, setAccountLabel] = useState<string | undefined>(undefined);
  // story #3426 — undefined="연결 조회 전/실패, 아직 모른다"(§3-2와 같은 축) · 조회 성공하면
  // 연결의 can_unpublish/unpublish_blocked_reason 그대로.
  // story #3458 — connectionStatus 추가(같은 조회, 새 왕복 0).
  const [unpublishGate, setUnpublishGate] = useState<
    { canUnpublish: boolean; blockedReason: 'unsupported' | 'scope_insufficient' | null; connectionStatus: ChannelConnectionInfo['status'] } | undefined
  >(undefined);
  const [limit, setLimit] = useState<PublishingLimitState>({ status: 'loading' });
  // story #3500(BE #3498, PO 確定 2026-09-05 — BE 미착지, 계약만 고정) — 생성 비용
  // 한도 잔량(별도 non-blocking 왕복, limit과 동형 원칙)·상신 시 실을 예상 비용
  // 입력(선택, 문자열 상태 — 빈 문자열=body에 안 실음).
  const [genBudget, setGenBudget] = useState<GenerationBudgetState>({ status: 'loading' });
  // story #3808(Phase3·3-3 PR5a, 페드루 PO 確定 2026-09-12) — X 종량 API 지출 월
  // 상한 잔량(별도 왕복, genBudget과 동형 원칙 — 다른 지갑이라 다른 state·다른
  // fetch). x/x_sandbox 채널 draft에서만 렌더(아래 마운트 지점 조건).
  const [apiUsageBudget, setApiUsageBudget] = useState<ApiUsageBudgetState>({ status: 'loading' });
  const [estimatedCostInput, setEstimatedCostInput] = useState('');
  // doc a0da40c9 §19-8 — 422 배너는 별도 state(구조화된 4값+통화)로 렌더한다. submitResult
  // (일반 오류 배너)와 다른 자리 — 이 배너는 label+value 두 칸 목록이라 문자열 하나로
  // 뭉치면 §19-8이 요구하는 구조를 못 그린다.
  const [genBudgetExceeded, setGenBudgetExceeded] = useState<
    { limitMinor: number; spentMinor: number; estimatedCostMinor: number; remainingMinor: number; currency: GenerationBudgetCurrency } | null
  >(null);
  // PO REQUIRED②(2026-09-05, PR#3848 리뷰) — `currency ?? 'KRW'` 조립 제거(site_post
  // 상세와 동형 처방, generation-budget-indicator.tsx 참조).
  const generationBudgetUsable =
    genBudget.status === 'ok' && genBudget.limitMinor !== null && genBudget.currency !== null
    && genBudget.remainingMinor !== null && genBudget.spentMinor !== null;
  const generationBudgetCurrency: GenerationBudgetCurrency | null =
    genBudget.status === 'ok' ? genBudget.currency : null;
  // story #3808(PR5c, 페드루 PO 確定 2026-09-12) — apiUsageBudget과 동형(다른
  // 지갑이라 다른 state, generationBudgetCurrency와 같은 파생 방식).
  const apiUsageBudgetCurrency: GenerationBudgetCurrency | null =
    apiUsageBudget.status === 'ok' ? apiUsageBudget.currency : null;
  const [apiUsageBudgetExceeded, setApiUsageBudgetExceeded] = useState<
    { limitMinor: number; spentMinor: number; estimatedCostMinor: number; remainingMinor: number; currency: GenerationBudgetCurrency } | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0); // story 5048 ⑤: 「불러오기 실패」의 «다시 시도» — 올리면 아래 읽기 효과가 다시 돈다(404 · 403엔 안 쓴다)
  // story #3662(campaigns/[campaignId]/page.tsx:76 선례, 유나 確定) — notFound/loadError
  // 하나였던 것에 forbidden을 더해 서버 status를 그대로 세 갈래로 가른다(추정 0).
  const [notFound, setNotFound] = useState(false);
  const [forbidden, setForbidden] = useState(false);

  // story #3428(T3-M·§17-16) — 어댑터가 선언한 이미지 규격(연결 응답에서 읽음).
  // undefined="아직 모른다"(연결 조회 전/실패) — maxCount<=0과 동형으로 첨부 칸을
  // 그리지 않는다(둘 다 "모른다"와 "미지원"을 같은 쪽으로 fail-closed).
  const [imageSpec, setImageSpec] = useState<
    | {
        maxCount: number; formats: string[]; maxBytes: number; aspectMax: number;
        // story #3530(BE #3872이 어댑터·검증엔 이미 선언했으나 연결 응답엔 없던
        // 갭) — 0=하한 미선언(§17-16 규율의 반대 방향: 0을 1:∞로 뒤집지 않는다,
        // 태그가 이 값을 아예 안 그린다).
        aspectMin: number;
        widthMin: number; widthMax: number; colorSpace: string;
        // story #3538 — image_required(additive, imageSpec 계열 나머지와 동형 관례).
        imageRequired: boolean;
      }
    | undefined
  >(undefined);
  const [imageUploadStatus, setImageUploadStatus] = useState<
    | { phase: 'idle' }
    | { phase: 'requesting_url' }
    | { phase: 'uploading' }
    | { phase: 'confirming' }
    | { phase: 'error'; text: string; raw?: string }
  >({ phase: 'idle' });
  // ②(유나 지적, 2026-09-04) — 실제 파일 선택은 hidden input이 하고, 화면엔 라벨 붙은
  // Button만 보인다(브라우저 기본 컨트롤 로케일 불일치 회피).
  const imageFileInputRef = useRef<HTMLInputElement>(null);

  // story #3550(Phase2·풀스택, BE 2/2 #3910 계약 확定 2026-09-06) — 캐러셀 N장.
  // position 순 전체 목록(단수 대표 1장 계약·draft.thumbnail_url은 무변경 — 별개
  // 엔드포인트). imagesActionError는 삭제·재정렬 실패 전용(업로드 실패는
  // imageUploadStatus가 이미 진다 — 자리를 안 섞는다).
  const [images, setImages] = useState<ChannelPostImageResponse[]>([]);
  const [imagesActionInProgress, setImagesActionInProgress] = useState(false);
  const [imagesActionError, setImagesActionError] = useState<{ text: string; raw?: string } | null>(null);

  // story #3556(Phase2·FE, BE #3554/#3911 후속 계약, 페드루 PO 確定 2026-09-06) — 릴스
  // 영상 규격(image_*와 동형 관례). maxBytes<=0="아직 모른다/미지원"(fail-closed,
  // imageSpec과 동형 — 첨부 칸 자체를 안 그린다).
  const [videoSpec, setVideoSpec] = useState<
    | { maxBytes: number; maxSeconds: number; minSeconds: number; aspectTarget: number; aspectTolerance: number; codecs: string[] }
    | undefined
  >(undefined);
  // ①(PO 確定 그라운딩 2026-09-06) — 영상 전용 삭제 API 없음. FE는 «교체» 한 동작만
  // (재업로드=새 버전으로 새 영상, 기존 확인 다이얼로그 불요 — 이미지 캐러셀과 달리
  // 목록이 아니라 슬롯 1개). 초기값은 draft.video_url(있으면 재생 URL만, 메타는
  // 모른다 — 별도 GET이 없다, 확定 갭②)로 seed하고, 이 세션에서 새로 업로드하면
  // confirm 응답의 풍부한 메타(길이·해상도·코덱)로 교체된다.
  const [video, setVideo] = useState<
    | { videoUrl: string; durationSeconds?: number; width?: number; height?: number; codec?: string; originalBytes?: number }
    | null
  >(null);
  // ③(PO 確定 2026-09-06) — uploading 단계는 XHR upload.onprogress로 % 표시(서명
  // PUT은 XHR로 보낸다, fetch는 업로드 진행률 이벤트가 없다). 나머지 단계는 이미지와
  // 동형 텍스트 라벨.
  // story #4336 PR2 — 영상 확정 작업을 기다리는 동안 화면을 떠나면 묻기를 멈춘다.
  const videoJobAbortRef = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    videoJobAbortRef.current = controller;
    return () => controller.abort();
  }, []);
  const [videoUploadStatus, setVideoUploadStatus] = useState<
    | { phase: 'idle' }
    | { phase: 'requesting_url' }
    | { phase: 'uploading'; progress: number }
    // story #4336 PR2 — slow = 작업을 SLOW_JOB_NOTICE_MS 넘게 기다리는 중(같은 줄에 «창을 닫아도 계속 처리돼요»).
    | { phase: 'confirming'; slow?: boolean }
    | { phase: 'error'; text: string; raw?: string }
  >({ phase: 'idle' });
  const videoFileInputRef = useRef<HTMLInputElement>(null);

  // story #3808(Phase3·3-3 PR5b-2, 페드루 PO 確定 2026-09-12) — 스레드(연속 게시)
  // 이어쓰기 상한(image_max_count와 동형 관례). 0="아직 모른다/미지원"(fail-closed
  // — 「스레드 이어쓰기」 목록 UI 자체를 안 그린다, 채널 이름 하드코딩 금지).
  const [threadMaxSegments, setThreadMaxSegments] = useState(0);
  // 이어쓰기 목록(헤드 제외 — 헤드는 기존 text). 저장 시 channel_payload.thread로
  // 그대로 실린다. 빈 배열=스레드 아님(channel_payload 자체를 null로 보낸다).
  const [threadSegments, setThreadSegments] = useState<string[]>([]);

  // story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — image_required와
  // 동형(어댑터 성질, 하드코딩 금지 축). false="아직 모른다/미지원".
  const [videoRequired, setVideoRequired] = useState(false);
  // thread_max_segments와 동형(0/false="이 채널은 이 필드 블록 자체가 없다") —
  // 「제목·태그·카테고리·공개범위」 카드 렌더 여부를 이 값 하나로 가른다.
  const [youtubeMetadataEnabled, setYoutubeMetadataEnabled] = useState(false);
  // 플랫폼(Sprintable 자체 OAuth 앱) 감사 미완 — 고객·연결 무관 앱 전체 축(PO 決定②).
  const [youtubePrivacyLocked, setYoutubePrivacyLocked] = useState(false);
  // channel_payload.youtube 그대로(저장 시 재조립). title 필수(youtubeMetadataEnabled
  // 일 때만 상신을 막는 사유가 된다 — imageRequiredAndMissing과 동형 관례).
  const [youtubeTitle, setYoutubeTitle] = useState('');
  // 쉼표 구분 원문 그대로 편집(저장 시에만 분리·trim). 배열 state로 바로 들고
  // 있으면 "쉼표 입력 중" 사용자 타이핑 흐름이 매 keypress마다 끊긴다.
  const [youtubeTagsRaw, setYoutubeTagsRaw] = useState('');
  const [youtubeCategoryId, setYoutubeCategoryId] = useState<string>('');
  const [youtubePrivacyStatus, setYoutubePrivacyStatus] = useState<'public' | 'unlisted' | 'private'>('private');

  const [text, setText] = useState('');
  // story #3517(BE #3867 조각②, PO 정정 2026-09-05) — 댓글 「스토리로 전환」
  // 다이얼로그의 「게시물 제목」 prefill. 채널 포스트엔 정식 제목이 없다 — 1순위는
  // draft.source_title(원문에서 파생된 글이면 이미 실려 있다, #3817), 없으면(순수
  // 신규 작성 등) 본문 앞부분을 잘라 대용으로 쓴다.
  const commentsPostTitle = draft?.source_title
    ?? (text.length > 60 ? `${text.slice(0, 60).trimEnd()}…` : text);
  const [linkUrl, setLinkUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string; raw?: string } | null>(null);
  // story #3472 2부(BE 3471/#3825, 유나 §16-7 정본 2026-09-05) — 초안 create/update
  // 응답과 상신 422 CONTENT_RULE_VIOLATION이 함께 채우는 하나의 목록. "필드 옆" 렌더
  // 단위가 이것 하나다 — 상신 422는 새 배너를 만들지 않고 이 state를 서버 응답으로
  // 갱신한다(§16-7 "상신 422는 새 배너를 만들지 않는다").
  const [violations, setViolations] = useState<ContentRuleViolation[]>([]);

  // story #3422 ②-d — 예약 상신 다이얼로그. serverError는 클라 검증 통과 뒤에도 상신
  // 사이 시각이 흘러 서버가 422로 거부하는 경로(parseScheduledAtServerError)만 담는다
  // — 다이얼로그가 안 닫혀 재선택 가능하게 유지한다.
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [scheduleServerError, setScheduleServerError] = useState<'past_or_invalid' | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitResult, setSubmitResult] = useState<
    { type: 'success'; gateId: string } | { type: 'error'; text: string; raw?: string; heldByDraftId?: string } | null
  >(null);

  // story #3402 PR2 ②-b — 발행(T7). confirm 다이얼로그 없음(site-posts와 동형 — 되돌릴 수
  // 없는 쪽은 발행 취소이지 발행 자체가 아니다, handleUnpublish만 ConfirmDialog를 쓴다).
  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<
    | { type: 'success' }
    | { type: 'scheduled'; scheduledAt?: string }
    | { type: 'error'; text: string; raw?: string; externalImpact?: ReturnType<typeof describeExternalImpact> }
    | null
  >(null);

  // story #3426 ①-c — 예약 취소·회수. 둘 다 되돌릴 수 없는(또는 되돌리기 번거로운) 상태
  // 전환이라 ConfirmDialog를 거친다(site-posts::handleUnpublish와 동형 — story #2416).
  const [cancelScheduledConfirmOpen, setCancelScheduledConfirmOpen] = useState(false);
  // story #4336 — 워커 예산 밖으로 멈춘 발행의 취소(공급자에 아무것도 안 간 명령만 · 확인 창 없음 · 유나).
  const [cancellingPublish, setCancellingPublish] = useState(false);
  const [cancelPublishResult, setCancelPublishResult] = useState<'success' | 'too_late' | 'failed' | null>(null);
  const [cancellingScheduled, setCancellingScheduled] = useState(false);
  // story #3454(유나 Design FAIL, PR#3801) — 8곳 중 이 state만 raw가 없었다. 같은
  // 패턴으로 마저 닫는다.
  const [cancelScheduledResult, setCancelScheduledResult] = useState<{ type: 'success' } | { type: 'error'; text: string; raw?: string } | null>(null);

  const [unpublishConfirmOpen, setUnpublishConfirmOpen] = useState(false);
  const [unpublishing, setUnpublishing] = useState(false);
  // story #3454(retryResult와 같은 발견 — 티켓 범위 밖이지만 같은 파일·같은 버그 종류라
  // 함께 고친다, PO 보고에 별도 표기) — 이 state도 raw 자체가 없었다.
  const [unpublishResult, setUnpublishResult] = useState<{ type: 'success' } | { type: 'error'; text: string; raw?: string } | null>(null);

  // story #3614(Phase2·BE+FE, 페드루 PO 確定 2026-09-07) — 초안 폐기(withdraw).
  // unpublish와 동형 3종 state(confirm/pending/result) — 새 패턴 발명 0.
  const [withdrawConfirmOpen, setWithdrawConfirmOpen] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawResult, setWithdrawResult] = useState<{ type: 'success' } | { type: 'error'; text: string; raw?: string } | null>(null);

  // story f061c1a3(#3422 AC3 잔여) — 실패 배지 「재시도」 클릭 배선. dead_letter·
  // needs_check 둘 다 같은 다이얼로그를 쓴다 — needs_check만 추가로 「확認했습니다」
  // 체크가 확認 버튼을 잠근다(AC2, 체크 前 비활성·후 활성).
  const [retryConfirmOpen, setRetryConfirmOpen] = useState(false);
  const [retryChecklistConfirmed, setRetryChecklistConfirmed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  // story #3454(유나 지적, PR#3798 Design review) — 다른 여섯 결과 state와 동형으로
  // raw를 담는다(§4-1 "원문을 접어서 함께 보존한다" — 이 state만 raw 자체가 없어서 재시도
  // 실패 시에만 원문이 안 남던 것을 맞춘다).
  const [retryResult, setRetryResult] = useState<PublicationRetryResult | null>(null);

  useEffect(() => {
    if (!orgId || !draftId) return;
    let cancelled = false;
    async function load() {
      setLoading(true);
      setLoadError(false);
      setNotFound(false);
      setForbidden(false);
      try {
        const [draftRes, versionsRes] = await Promise.all([
          fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}`),
          fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/versions`),
        ]);
        if (cancelled) return;
        if (!draftRes.ok || !versionsRes.ok) {
          // story #3662 — 주 데이터(draftRes)의 status로만 가른다(versionsRes는 같은
          // draft를 다른 각도로 보는 것이라 draftRes가 404/403이면 versionsRes도 사실상
          // 같은 사유일 것 — draftRes.ok인데 versionsRes만 404/403인 경우는 서버 불변식
          // 위반에 가까워 그 외/loadError로 접는다, 지어내지 않는다).
          if (draftRes.status === 404) {
            setNotFound(true);
          } else if (draftRes.status === 403) {
            setForbidden(true);
          } else {
            setLoadError(true);
          }
          return;
        }
        const draftJson = (await draftRes.json().catch(() => null)) as { data?: ChannelPostDraftDetail } | null;
        const versionsJson = (await versionsRes.json().catch(() => null)) as { data?: ChannelPostVersion[] } | null;
        const d = draftJson?.data;
        const list = versionsJson?.data ?? [];
        setDraft(d ?? null);
        // story #3590(유나 §17-23⑤-1 정정, 페드루 PO 確定 2026-09-06) — BE #3944가
        // video_meta(additive)를 실어 준 뒤로는 재로드에서도 confirm 응답과 같은
        // 필드명으로 seed한다(formatVideoMetaLine이 같은 코드로 같은 문장을 낸다
        // — 새 문구 조립 0). video_meta가 없으면(BE 미착지·video_row 없음) 종전대로
        // videoUrl만 seed하고 메타는 "모른다"(undefined)로 남긴다.
        setVideo(d?.video_url
          ? {
              videoUrl: d.video_url,
              ...(d.video_meta
                ? {
                    durationSeconds: d.video_meta.duration_seconds,
                    width: d.video_meta.width,
                    height: d.video_meta.height,
                    codec: d.video_meta.codec,
                    originalBytes: d.video_meta.original_bytes,
                  }
                : {}),
            }
          : null);
        // story #3514(doc a0da40c9, PO 確定 2026-09-05) — lint-on-read. 저장/상신
        // 응답에서만 갱신되던 위반 목록을 로드 시점에도 채운다 — "저장 없이" 위반
        // 목록·상신 비활성이 선다(§16-7을 읽기까지 넓힘). 계약 없으면(BE 미착지)
        // undefined → 빈 배열(지어내지 않는다).
        setViolations(d?.violations ?? []);
        setVersions(list);
        const latest = list[list.length - 1];
        if (latest) {
          setText(latest.text);
          setLinkUrl(latest.link_url ?? '');
          // story #3808(PR5b-2) — 스레드 이어쓰기 목록도 최신 버전 기준으로 seed.
          setThreadSegments(latest.channel_payload?.thread ?? []);
          // story #3815(PR4, PO 正정) — YouTube 메타데이터도 최신 버전 기준으로
          // seed(thread와 동형 관례, channel_payload 최상위 camelCase). 없으면
          // 빈 값으로(지어내지 않는다 — 새 초안은 항상 이 상태).
          setYoutubeTitle(latest.channel_payload?.title ?? '');
          setYoutubeTagsRaw(latest.channel_payload?.tags?.join(', ') ?? '');
          setYoutubeCategoryId(latest.channel_payload?.categoryId ?? '');
          setYoutubePrivacyStatus(latest.channel_payload?.privacyStatus ?? 'private');
          // story #3550 — N장 목록(현재 버전 기준)도 초기 로드 때 같이 가져온다.
          // 실패해도 페이지 전체를 막지 않는다(첨부 0장으로 보이는 것과 "조회
          // 실패"를 이 자리에서 구별해 봐야 아직 아무 UI도 없다 — 빈 배열 유지).
          const imagesRes = await fetchWithAuth(
            `/api/organizations/${orgId}/channel-posts/drafts/${draftId}/versions/${latest.version_id}/assets`,
          ).catch(() => null);
          if (!cancelled && imagesRes?.ok) {
            const imagesJson = (await imagesRes.json().catch(() => null)) as { data?: ChannelPostImageResponse[] } | null;
            if (imagesJson?.data) setImages(imagesJson.data);
          }
        }
        if (d) {
          const connRes = await fetchWithAuth(`/api/organizations/${orgId}/channel-connections`);
          if (!cancelled && connRes.ok) {
            const connJson = (await connRes.json().catch(() => null)) as { data?: ChannelConnectionInfo[] } | null;
            const conn = connJson?.data?.find((c) => c.id === d.connection_id);
            // AC6 — 계약 필드 자체가 없거나 연결을 못 찾으면 "모른다"(undefined)로 남긴다.
            // 값이 명시적으로 null이면 "선언 안 함"(한도 미확認)으로 구별한다.
            setMaxTextLength(conn ? conn.max_text_length : undefined);
            // AC9 — account_label 없으면 폴백(지어내지 않는다). story #3671(3661 후속) —
            // account_id를 그대로 쓰면 webhook류가 139자 URL로 문장을 무너뜨린다
            // (channel-label.ts::channelConnectionIdentityLabel, 3661과 동형 처방).
            if (conn) setAccountLabel(channelConnectionIdentityLabel(conn, channelLabel));
            // story #3426 — can_unpublish/unpublish_blocked_reason은 draft가 아니라
            // 이 연결 응답에 실린다(그라운딩 확認) — 새 왕복을 만들지 않고 같은 응답에서 읽는다.
            if (conn) {
              setUnpublishGate({
                canUnpublish: conn.can_unpublish, blockedReason: conn.unpublish_blocked_reason, connectionStatus: conn.status,
              });
            }
            // story #3428(T3-M) — 이미지 규격(어댑터 성질) 그대로 읽는다(하드코딩 금지 축).
            if (conn) {
              setImageSpec({
                maxCount: conn.image_max_count, formats: conn.image_formats, maxBytes: conn.image_max_bytes,
                aspectMax: conn.image_aspect_max, aspectMin: conn.image_aspect_min,
                widthMin: conn.image_width_min, widthMax: conn.image_width_max,
                // N(페드루 PO, 2026-09-04 13:27Z) — connection 응답에서 이미 읽던 필드가
                // imageSpec에 안 실려 규격 태그에 한 번도 안 나온 갭.
                colorSpace: conn.image_color_space,
                // story #3538 — image_required 그대로(하드코딩 X·채널명 분기 X).
                imageRequired: conn.image_required,
              });
            }
            // story #3556(BE #3554/#3911 어댑터 선언, 페드루 PO 確定 2026-09-06) —
            // 영상 규격(image_*와 동형 관례, 하드코딩 금지 축 그대로).
            if (conn) {
              setVideoSpec({
                maxBytes: conn.video_max_bytes, maxSeconds: conn.video_max_seconds,
                minSeconds: conn.video_min_seconds, aspectTarget: conn.video_aspect_target,
                aspectTolerance: conn.video_aspect_tolerance, codecs: conn.video_codecs,
              });
            }
            // story #3808(PR5b-2) — image_max_count와 동형 관례, 하드코딩 금지 축.
            if (conn) setThreadMaxSegments(conn.thread_max_segments);
            // story #3815(PR4) — video_required·youtube_metadata_required·privacy_locked
            // 그대로 읽는다(image_required·thread_max_segments와 동형 관례,
            // 하드코딩 금지 축).
            if (conn) {
              setVideoRequired(conn.video_required);
              setYoutubeMetadataEnabled(conn.youtube_metadata_required);
              setYoutubePrivacyLocked(conn.privacy_locked);
            }
          }

          // AC7 — 한도 잔량은 별도 왕복(휴먼 전용 엔드포인트, provider 실조회라 느릴 수
          // 있어 draft/versions 로드를 막지 않는다). 실패해도 화면 전체를 막지 않고
          // "조회 실패" 상태로만 남긴다(§3-2 "모른다를 다르다로 접지 않는다").
          fetchWithAuth(`/api/organizations/${orgId}/channel-connections/${d.connection_id}/publishing-limit`)
            .then(async (r) => {
              if (cancelled) return;
              if (!r.ok) {
                setLimit({ status: 'failed' });
                return;
              }
              const json = (await r.json().catch(() => null)) as
                { data?: { quota_usage: number; quota_total: number } } | null;
              if (!json?.data) {
                setLimit({ status: 'failed' });
                return;
              }
              setLimit({
                status: 'ok', quotaUsage: json.data.quota_usage, quotaTotal: json.data.quota_total,
                checkedAt: new Date().toISOString(),
              });
            })
            .catch(() => {
              if (!cancelled) setLimit({ status: 'failed' });
            });
        }
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [orgId, draftId, channelLabel, reloadTick]);

  // story #3500(BE #3498, PO 確定 2026-09-05 — BE 미착지, 계약만 고정) — 잔량은
  // 규칙과 별개 왕복(draft/versions 로드를 막지 않는다, `limit`과 동형 원칙).
  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    fetchWithAuth(`/api/organizations/${orgId}/generation-budget`)
      .then(async (r) => {
        if (cancelled) return;
        if (!r.ok) { setGenBudget({ status: 'failed' }); return; }
        const json = (await r.json().catch(() => null)) as
          | { data?: { limit_minor: number | null; spent_minor: number | null; remaining_minor: number | null; currency: 'KRW' | 'USD' | null; period: 'month' } }
          | null;
        if (!json?.data) { setGenBudget({ status: 'failed' }); return; }
        setGenBudget({
          status: 'ok',
          limitMinor: json.data.limit_minor,
          spentMinor: json.data.spent_minor,
          remainingMinor: json.data.remaining_minor,
          currency: json.data.currency,
          period: json.data.period,
        });
      })
      .catch(() => { if (!cancelled) setGenBudget({ status: 'failed' }); });
    return () => { cancelled = true; };
  }, [orgId]);

  // story #3808(Phase3·3-3 PR5a, 페드루 PO 確定 2026-09-12) — genBudget과 동형
  // 원칙(별개 왕복, draft/versions 로드를 막지 않는다). x/x_sandbox 채널 draft
  // 에서만 의미 있으니 그 조건에서만 부른다(다른 채널은 정책 자체가 없어 항상
  // limit_minor=null로 떨어질 뿐이지만, 불필요한 왕복 자체를 안 낸다).
  useEffect(() => {
    if (!orgId || !draft || (draft.channel !== 'x' && draft.channel !== 'x_sandbox')) return;
    let cancelled = false;
    fetchWithAuth(`/api/organizations/${orgId}/api-usage-budget`)
      .then(async (r) => {
        if (cancelled) return;
        if (!r.ok) { setApiUsageBudget({ status: 'failed' }); return; }
        const json = (await r.json().catch(() => null)) as
          | { data?: { limit_minor: number | null; spent_minor: number | null; remaining_minor: number | null; currency: 'KRW' | 'USD' | null; period: 'month' } }
          | null;
        if (!json?.data) { setApiUsageBudget({ status: 'failed' }); return; }
        setApiUsageBudget({
          status: 'ok',
          limitMinor: json.data.limit_minor,
          spentMinor: json.data.spent_minor,
          remainingMinor: json.data.remaining_minor,
          currency: json.data.currency,
          period: json.data.period,
        });
      })
      .catch(() => { if (!cancelled) setApiUsageBudget({ status: 'failed' }); });
    return () => { cancelled = true; };
  }, [orgId, draft]);

  const textLength = channelTextLength(text);
  // AC6 — 한도 미선언(null)이면 초과 판정 자체를 안 한다(지어내지 않는다, 상신은 막지 않음).
  const isOverLimit = typeof maxTextLength === 'number' && textLength > maxTextLength;

  // story #3808(PR5b-2, 페드루 PO 確定 2026-09-12) — 스레드 이어쓰기 세그먼트별
  // 검증(각 세그먼트가 maxTextLength 초과 시 상신 차단, thread_max_segments 초과
  // 시도 마찬가지 — BE _validate_thread_segments와 같은 두 축, FE는 화면에서
  // 미리 막을 뿐 최종 판정은 여전히 BE).
  const threadSegmentOverLimitIndexes = threadSegments
    .map((seg, i) => (typeof maxTextLength === 'number' && channelTextLength(seg) > maxTextLength ? i : -1))
    .filter((i) => i >= 0);
  // 발견 즉시 수정(2026-09-12) — thread_max_segments는 헤드 제외, channel_payload.
  // thread 배열 «자체»의 길이 상한이다(channel_adapters.py::ChannelAdapterConfig.
  // thread_max_segments 도크스트링·_validate_thread_segments의 `len(thread) >
  // max_segments` 그대로 — 헤드+1을 더해 비교하면 안 된다, 실 상한보다 1 먼저
  // 잠그는 off-by-one이었다: 캡처①이 9개에서 이미 「추가 비활성」으로 뜬 것도
  // 이 결함 때문 — BE는 10개까지 허용한다).
  const isThreadOverCap = threadMaxSegments > 0 && threadSegments.length > threadMaxSegments;
  const hasThreadBlockingIssue = threadSegmentOverLimitIndexes.length > 0 || isThreadOverCap;
  // story #3808(PR5b-2, 페드루 PO 確定 2026-09-12) — 「나머지 이어서 발행」은 새
  // 버튼이 아니라 기존 발행 버튼의 라벨 분기(신규 액션 0, view.partialSuccess와
  // 동형 관례 — 이 자리 바로 그 판정식 옆). 배열 마지막 원소가 published가
  // 아니면(=fail-stop 설계상 그 이후 세그먼트는 배열에 아예 없다) 부분 실패.
  const isThreadPartialFailure = !!(
    draft?.thread_segments && draft.thread_segments.length > 0
    && draft.thread_segments[draft.thread_segments.length - 1].status !== 'published'
  );
  // story #3808(PR5b-2 CHANGES, 페드루 PO 지적 2026-09-12 07:08Z) — 부분 실패는
  // 「이미 발행됐습니다 — 다시 발행할 새 내용이 없습니다」(view.publishable=false,
  // 헤드 기준 body-unchanged 방어망)의 대상이 아니다: 몸통이 안 바뀐 게 아니라
  // «아직 못 나간 뒤쪽 세그먼트가 있다»는 완전히 다른 사실이라, 그 방어망을
  // 그대로 물려받으면 라벨만 바뀐 채 버튼이 잠긴다(실측 사고). 나머지 건수·
  // 재개 시작 seq는 thread_segments 배열에서 FE가 계산(BE는 값만 낸다).
  const threadRemainingCount = draft?.thread_segments
    ? (threadSegments.length + 1) - draft.thread_segments.filter((s) => s.status === 'published').length
    : 0;
  const threadResumeFromSeq = draft?.thread_segments?.find((s) => s.status !== 'published')?.sequence;
  // story #3472 2부(§16-7) — "강도는 하나다 — 편집 중에도 「이대로는 상신할 수
  // 없습니다」를 말한다"·"severity가 없는 것은 알고 줄인 것"(첫 슬라이스=기계 검사
  // 둘 다 차단). 지금 계약엔 warn이 없어 위반이 있으면 전부 차단.
  const hasBlockingViolations = violations.length > 0;

  const handleSave = async () => {
    if (!orgId || !draft || imageUploadInProgress || videoUploadInProgress) return;
    setSaving(true);
    setSaveMessage(null);
    try {
      // story #3808(PR5b-2)·#3815(PR4, PO 正정 2026-09-12 13:26Z) — 스레드·YouTube
      // 메타데이터가 같은 슬롯을 공유한다(신규 컬럼 0). YouTube 필드는 channel_payload
      // «최상위»에 camelCase로(중첩 객체 아님 — BE 4225 `_validate_youtube_metadata`가
      // 최상위 키를 그대로 읽는다). 둘 다 비면 channel_payload 자체를 null로(§ 대칭
      // 그대로 — 빈 값을 "채널 성질이 있다"로 오독하지 않는다).
      const channelPayload: {
        thread?: string[]; title?: string; tags?: string[]; categoryId?: string | null;
        privacyStatus?: 'public' | 'unlisted' | 'private';
      } = {};
      if (threadSegments.length > 0) channelPayload.thread = threadSegments;
      if (youtubeMetadataEnabled) {
        channelPayload.title = youtubeTitle.trim();
        channelPayload.tags = youtubeTagsRaw.split(',').map((tag) => tag.trim()).filter(Boolean);
        channelPayload.categoryId = youtubeCategoryId || null;
        channelPayload.privacyStatus = youtubePrivacyStatus;
      }
      const res = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          work_item_id: draft.work_item_id,
          connection_id: draft.connection_id,
          text,
          link_url: linkUrl.trim() || null,
          channel_payload: Object.keys(channelPayload).length > 0 ? channelPayload : null,
        }),
      });
      if (res.ok) {
        setSaveMessage({ type: 'success', text: t('editSaved') });
        // story #3472 2부 — create 응답의 violations[]로 필드 옆 목록을 갱신한다(§16-7
        // "기본 처리는 필드 옆 목록을 서버 응답으로 갱신"). 계약에 없으면(BE 미착지) 빈
        // 배열 — 화면은 아무것도 지어내지 않는다.
        const json = (await res.json().catch(() => null)) as { data?: { violations?: ContentRuleViolation[] } } | null;
        setViolations(json?.data?.violations ?? []);
        const versionsRes = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/versions`);
        if (versionsRes.ok) {
          const versionsJson = (await versionsRes.json().catch(() => null)) as { data?: ChannelPostVersion[] } | null;
          if (versionsJson?.data) setVersions(versionsJson.data);
        }
      } else {
        const body = await res.json().catch(() => null);
        const info = parseSitePostApiError(body);
        setSaveMessage({
          type: 'error',
          text: info.humanMessageKey ? t(info.humanMessageKey) : (info.humanMessageFallback || t('editSaveFailed')),
          raw: info.raw,
        });
      }
    } catch {
      setSaveMessage({ type: 'error', text: t('editSaveFailed') });
    } finally {
      setSaving(false);
    }
  };

  // AC5 — 상신은 휴먼 전용이 아니다(actor_type 가드 없음) — 이 화면 자체는 휴먼만
  // 접근하므로 버튼 노출 자체엔 영향 없다. AC6 — 초과 상태면 버튼을 비활성화한다.
  const handleSubmitForApproval = async (scheduledAt?: string) => {
    if (!orgId || !draft || isOverLimit || hasBlockingViolations || hasThreadBlockingIssue || imageUploadInProgress || videoUploadInProgress || imageRequiredAndMissing || videoRequiredAndMissing || youtubeTitleMissing || youtubeTagsTooLong) return;
    const latest = versions[versions.length - 1];
    if (!latest) return;
    if (scheduledAt) setScheduleServerError(null);
    setSubmitting(true);
    setSubmitResult(null);
    setGenBudgetExceeded(null);
    try {
      // story #3500 — estimated_cost_minor는 값을 입력했을 때만 body에 실린다(빈
      // 문자열=선택 안 함, scheduled_at과 동형 조건부 포함 관례).
      const submitBody: { version_id: string; scheduled_at?: string; estimated_cost_minor?: number } = {
        version_id: latest.version_id,
      };
      if (scheduledAt) submitBody.scheduled_at = scheduledAt;
      // §19-1 — 입력은 큰단위(major), 서버로는 분단위(minor)만 보낸다. 변환은
      // generation-budget-indicator.tsx::majorToMinor 한 곳에서만. currency가
      // null이면 입력 자체가 안 그려져 이 값이 채워질 수 없다 — 방어적 재확認.
      if (estimatedCostInput !== '' && generationBudgetCurrency !== null) {
        submitBody.estimated_cost_minor = majorToMinor(Number(estimatedCostInput), generationBudgetCurrency);
      }
      const res = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/submit`, { timeoutMs: LONG_ROUTES.channelDraftSubmit.browserMs,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submitBody),
      });
      if (res.ok) {
        if (scheduledAt) setScheduleDialogOpen(false);
        const json = (await res.json().catch(() => null)) as { data?: { gate_id?: string } } | null;
        const gateId = json?.data?.gate_id;
        if (gateId) {
          setSubmitResult({ type: 'success', gateId });
        } else {
          setSubmitResult({ type: 'error', text: t('submitFailed'), raw: JSON.stringify(json) });
        }
      } else {
        const body = await res.json().catch(() => null);
        // story #3472 2부(유나 §16-7) — "상신 422는 새 배너를 만들지 않는다". 위반은
        // 이미 필드 옆에 서 있던 것이라 여기서는 그 목록을 서버 응답으로 갱신만 하고
        // 끝낸다(submitResult 일반 오류 배너로 안 떨어뜨린다). "화면 밖 필드"·"화면에
        // 없던 새 위반" 두 예외 배너는 이번 슬라이스 범위 밖(후속).
        const ruleViolationBody = body as { error?: { code?: string; violations?: ContentRuleViolation[] } } | null;
        if (ruleViolationBody?.error?.code === 'CONTENT_RULE_VIOLATION') {
          setViolations(ruleViolationBody.error.violations ?? []);
          return;
        }
        // story #3422 ②-d(페드루 PO 지적 2026-09-04 10:49Z) — scheduled_at을 실은
        // 요청만 이 폴백을 본다(예약 아닌 상신에서 이 shape가 뜰 리 없다 — 그래도
        // 방어적으로 scheduledAt 유무로 먼저 좁힌다). 감지되면 다이얼로그를 안 닫고
        // 사람 문장만 갱신 — submitResult(하단 일반 오류 배너)는 안 건드린다.
        if (scheduledAt) {
          const scheduleError = parseScheduledAtServerError(body);
          if (scheduleError) {
            setScheduleServerError(scheduleError);
            return;
          }
        }
        const info = parseSitePostApiError(body);
        // story #3402·PR#3764/#3767 — CHANNEL_POST_GATE_ALREADY_HELD. site와 kind는
        // 공유하되 slug/lang이 없다(채널 포스트 모델 자체에 title이 없다) — 페드루 PO
        // 정정(2026-09-04 02:00Z, doc §5 12행 정본): ①best-effort로 상대 초안
        // GET drafts/{holding_draft_id}의 text_preview(story #3767, 곧 착지·필드
        // 부재면 자연히 ②로 떨어진다)를 먼저 시도 ②실패/부재 시 "Threads 초안
        // ····<4자>" 폴백. **4자는 holding_draft_id 앞 4자**다(connection_id는 그
        // 초안을 쥔 다른 초안 전부가 같은 값이라 식별력이 0 — 링크 대상과 같은
        // 식별자를 써야 사람이 "이 문구가 저 링크"라고 알 수 있다). ⛔"합치기"류
        // 문구는 쓰지 않는다(제품에 없는 동작 — doc §5 각주 명시).
        if (info.kind === 'gate_already_held' && info.heldByDraftId) {
          const holdingDraftId = info.heldByDraftId;
          const holdingChannelLabel = channelLabel(info.heldByChannel ?? 'threads');
          let holdingLabel = `${holdingChannelLabel} 초안 ····${holdingDraftId.slice(0, 4)}`;
          try {
            const holdingRes = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${holdingDraftId}`);
            if (holdingRes.ok) {
              const holdingJson = (await holdingRes.json().catch(() => null)) as
                { data?: { text_preview?: string | null } } | null;
              const preview = holdingJson?.data?.text_preview;
              if (preview) holdingLabel = preview;
            }
          } catch {
            // best-effort — 조회 실패는 위 폴백 문구로 graceful(지어내지 않되 화면을
            // 막지도 않는다, gates/[id]/page.tsx memberNames 관례와 동형).
          }
          setSubmitResult({
            type: 'error',
            text: holdingLabel,
            raw: info.raw,
            heldByDraftId: holdingDraftId,
          });
        } else if (
          info.kind === 'generation_budget_exceeded'
          && typeof info.limitMinor === 'number' && typeof info.spentMinor === 'number'
          && typeof info.estimatedCostMinor === 'number' && typeof info.remainingMinor === 'number'
          // PO REQUIRED②(2026-09-05) — 422 detail엔 currency가 없다(4값뿐). genBudget
          // GET이 실패/불완전(null)이면 통화를 모른 채 그릴 수 없어 구조화 배너를
          // 접고 일반 에러 문구로 폴백한다('KRW' 추정 안 함).
          && generationBudgetCurrency !== null
        ) {
          // doc a0da40c9 §19-8(디자인 유나 確定) — 전용 구조화 배너(사실 문장→4값
          // 두 칸 목록→행동 문장, generic submitResult 텍스트 배너와 다른 자리).
          // 입력값은 지우지 않는다(ScheduleAtDialog의 "서버 오류 시 입력 유지" 관례와
          // 동형 — 사람이 다시 타이핑하지 않아도 되게).
          setGenBudgetExceeded({
            limitMinor: info.limitMinor, spentMinor: info.spentMinor,
            estimatedCostMinor: info.estimatedCostMinor, remainingMinor: info.remainingMinor,
            currency: generationBudgetCurrency,
          });
        } else {
          setSubmitResult({
            type: 'error',
            text: info.humanMessageKey ? t(info.humanMessageKey) : (info.humanMessageFallback || t('submitFailed')),
            raw: info.raw,
          });
        }
      }
    } catch {
      setSubmitResult({ type: 'error', text: t('submitFailed') });
    } finally {
      setSubmitting(false);
    }
  };

  // story #3428(T3-M) — 이미지 첨부 2단계(발급→PUT→confirm). PUT 자체는 fetchWithAuth를
  // 안 쓴다(서명 URL 자체가 인증이라 우리 Authorization 헤더를 붙이면 GCS 서명이 깨진다
  // — avatar_upload.py 소비부와 동형 관례). confirm 성공은 새 버전을 만들므로(BE
  // 620beefc) draft의 이미지 필드만 그 자리에서 병합하고(handlePublish와 동형 — 응답
  // 필드만 병합, 재조회 안 함) versions만 재조회한다(text/link_url 입력값은 안 건드려
  // — 사용자가 아직 저장 안 한 편집 중 텍스트를 잃지 않는다).
  const handleImageFileSelected = async (file: File) => {
    if (!orgId || !draft) return;
    setImageUploadStatus({ phase: 'requesting_url' });
    try {
      const urlRes = await fetchWithAuth(
        `/api/organizations/${orgId}/channel-posts/drafts/${draftId}/assets/upload-url`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content_type: file.type }) },
      );
      if (!urlRes.ok) {
        const body = await urlRes.json().catch(() => null);
        const info = parseSitePostApiError(body);
        setImageUploadStatus({ phase: 'error', text: describeChannelImageError(info, t), raw: info.raw });
        return;
      }
      const urlJson = (await urlRes.json().catch(() => null)) as
        { data?: { upload_url: string; object_path: string; required_put_headers: Record<string, string> } } | null;
      const uploadInfo = urlJson?.data;
      if (!uploadInfo) {
        setImageUploadStatus({ phase: 'error', text: t('errorChannelImageUploadFailed') });
        return;
      }

      setImageUploadStatus({ phase: 'uploading' });
      const putRes = await fetch(uploadInfo.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': file.type, ...uploadInfo.required_put_headers },
        body: file,
      });
      if (!putRes.ok) {
        setImageUploadStatus({ phase: 'error', text: t('errorChannelImageUploadFailed') });
        return;
      }

      setImageUploadStatus({ phase: 'confirming' });
      const confirmRes = await fetchWithAuth(
        `/api/organizations/${orgId}/channel-posts/drafts/${draftId}/assets/confirm`,
        { timeoutMs: LONG_ROUTES.channelAssetConfirm.browserMs, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ object_path: uploadInfo.object_path }) },
      );
      if (!confirmRes.ok) {
        const body = await confirmRes.json().catch(() => null);
        const info = parseSitePostApiError(body);
        setImageUploadStatus({ phase: 'error', text: describeChannelImageError(info, t), raw: info.raw });
        return;
      }
      const confirmJson = (await confirmRes.json().catch(() => null)) as { data?: ChannelPostImageResponse } | null;
      const image = confirmJson?.data;
      if (!image) {
        setImageUploadStatus({ phase: 'error', text: t('errorChannelImageUploadFailed') });
        return;
      }
      // B1(페드루 PO, 2026-09-04 13:26Z) — confirm이 새 버전을 만들며 서버가
      // _reseal_gate_on_new_version(backend/app/services/channel_posts.py)으로 approved
      // 게이트를 재오픈+reapproval_required=true로 바꾼다. 이미지 필드만 로컬 병합하면
      // gate_status/reapproval_required가 낡아 화면은 "승인됨·발행 가능"으로 남는데
      // 서버는 재승인을 요구한다(눌러야 서버가 거부) — 단건 GET(PR#3788)으로 서버 값을
      // 통째로 교체한다. text/linkUrl은 별도 state라 입력 중이던 내용은 안 건드린다.
      // story #3519(§16-7 2부, PO 確定 2026-09-05) — 이 재조회 둘은 이미지 업로드 자체가
      // 끝난 뒤의 부수 새로고침이다(§17 "화면이 판정 X"). 격리가 없어 재조회 쪽이
      // 네트워크단 reject하면 바깥 catch가 "이미지 업로드 실패"로 오문구를 냈다 — 이미지는
      // 이미 confirm까지 성공했는데(image 변수가 이미 참조 가능한 시점) 사용자는 업로드
      // 자체가 실패한 걸로 오인한다. leg별로 격리해 재조회 실패가 업로드 성공 신호를
      // 삼키지 않게 한다.
      // story #3550 — confirm 응답은 새로 붙은 이미지 1장뿐이라(캐러셀 목록 전체가
      // 아니다), 새 버전(image.version_id — carry-forward로 기존 이미지도 이 버전에
      // 옮겨 붙는다, delete/reorder와 동형 버전 승계) 기준으로 목록을 다시 받는다.
      // 로컬로 배열에 추가만 하면 carry-forward 규칙을 이 화면이 지어내는 셈이라
      // 안 한다.
      const [draftRes, versionsRes, imagesRes] = await Promise.all([
        fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}`).catch(() => null),
        fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/versions`).catch(() => null),
        fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/versions/${image.version_id}/assets`).catch(() => null),
      ]);
      if (draftRes?.ok) {
        const draftJson = (await draftRes.json().catch(() => null)) as { data?: ChannelPostDraftDetail } | null;
        if (draftJson?.data) setDraft(draftJson.data);
      }
      if (versionsRes?.ok) {
        const versionsJson = (await versionsRes.json().catch(() => null)) as { data?: ChannelPostVersion[] } | null;
        if (versionsJson?.data) setVersions(versionsJson.data);
      }
      if (imagesRes?.ok) {
        const imagesJson = (await imagesRes.json().catch(() => null)) as { data?: ChannelPostImageResponse[] } | null;
        if (imagesJson?.data) setImages(imagesJson.data);
      }
      setImageUploadStatus({ phase: 'idle' });
    } catch {
      setImageUploadStatus({ phase: 'error', text: t('errorChannelImageUploadFailed') });
    }
  };

  // story #3556(Phase2·FE, PO 確定③ 2026-09-06) — fetch()는 업로드 진행률 이벤트가
  // 없다(response body 스트림만 관측 가능, request body 진행은 XHR 전용 API).
  // 100MB(이미지 8MB 대비)라 무프로그레스 텍스트만으로는 체감이 나쁘다는 그라운딩
  // 지적을 XHR upload.onprogress로 처방 — signed URL PUT 이 단계만 XHR, 나머지
  // (upload-url 발급·confirm)는 기존 fetchWithAuth 그대로.
  // story #3575(⑤, 유나 §17-23③/⑤ 확定 2026-09-06) — 실패를 "응답 있음(상태코드
  // 앎)"과 "응답 없음(네트워크 미도달)" 둘로 가른다. 전자는 "다시 시도"가 틀린
  // 안내일 수 있다(규격/서명 문제면 같은 파일로 재시도해도 또 실패) — 후자만
  // "연결을 확인한 뒤 다시 시도"가 맞는 말. status===null이 "응답 자체가 없었다"
  // 신호(xhr.onerror — DNS/CORS/네트워크 단절 등, 서버가 아예 안 보였다).
  interface PutVideoResult {
    ok: boolean;
    status: number | null;
    responseText: string;
  }

  function putVideoWithProgress(
    uploadUrl: string, file: File, headers: Record<string, string>, onProgress: (pct: number) => void,
  ): Promise<PutVideoResult> {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', uploadUrl);
      // story #3577(유나 헤더 실측·페드루 PO 지적 2026-09-06) — Content-Type을 여기서
      // 또 세팅하면 호출부가 이미 headers에 실어 보낸 값과 겹쳐 setRequestHeader가
      // 같은 헤더 이름을 이어붙인다("video/mp4, video/mp4") → GCS V4 서명 불일치로
      // PUT 403(dev 영상 첨부 100% 실패, 3556 관문). 헤더 출처는 호출부(headers 인자)
      // 하나뿐 — required_put_headers가 정본, file.type은 그게 없을 때만의 폴백이며
      // 그 병합은 호출부가 이미 한다({'Content-Type': file.type, ...required_put_headers}).
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => resolve({
        ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, responseText: xhr.responseText ?? '',
      });
      xhr.onerror = () => resolve({ ok: false, status: null, responseText: '' });
      xhr.send(file);
    });
  }

  // story #3556(Phase2·FE, BE #3554/#3911 계약, 페드루 PO 確定 2026-09-06) — 릴스
  // 영상 첨부. handleImageFileSelected와 동형 2단계(발급→PUT→confirm)이나 PUT만
  // XHR(진행률)·삭제 API가 없어(確定①) 이 함수 자체가 "첨부"이자 "교체"다(재호출
  // 시마다 새 버전+새 영상 행, BE가 알아서 이전 영상을 carry-forward 안 한다 —
  // confirm_channel_post_video_upload docstring).
  const handleVideoFileSelected = async (file: File) => {
    if (!orgId || !draft) return;
    setVideoUploadStatus({ phase: 'requesting_url' });
    try {
      const urlRes = await fetchWithAuth(
        `/api/organizations/${orgId}/channel-posts/drafts/${draftId}/assets/video/upload-url`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content_type: file.type }) },
      );
      if (!urlRes.ok) {
        const body = await urlRes.json().catch(() => null);
        const info = parseSitePostApiError(body);
        setVideoUploadStatus({ phase: 'error', text: describeChannelImageError(info, t), raw: info.raw });
        return;
      }
      const urlJson = (await urlRes.json().catch(() => null)) as
        { data?: { upload_url: string; object_path: string; required_put_headers: Record<string, string> } } | null;
      const uploadInfo = urlJson?.data;
      if (!uploadInfo) {
        // story #3575(⑤ 조건 1, 페드루 PO 지적 2026-09-06) — urlRes.ok=true(2xx)인데
        // 본문에 .data가 없다 — 응답 자체는 왔으니 "응답 있음" 갈래(상태코드+raw).
        setVideoUploadStatus({
          phase: 'error',
          text: t('errorChannelVideoUploadFailedWithStatus', { status: urlRes.status }),
          raw: JSON.stringify(urlJson),
        });
        return;
      }

      setVideoUploadStatus({ phase: 'uploading', progress: 0 });
      const putResult = await putVideoWithProgress(
        uploadInfo.upload_url, file, { 'Content-Type': file.type, ...uploadInfo.required_put_headers },
        (pct) => setVideoUploadStatus({ phase: 'uploading', progress: pct }),
      );
      if (!putResult.ok) {
        // story #3575(⑤, 유나 §17-23③/⑤ 확定) — 응답 있음(상태코드 앎)과 응답
        // 없음(네트워크 미도달) 갈래. "다시 시도" 문장은 후자에만(전자는 재시도해도
        // 같은 실패일 수 있다 — 규격/서명 문제는 시간이 해결 못 한다).
        if (putResult.status !== null) {
          setVideoUploadStatus({
            phase: 'error',
            text: t('errorChannelVideoUploadFailedWithStatus', { status: putResult.status }),
            raw: JSON.stringify({ status: putResult.status, response: putResult.responseText }),
          });
        } else {
          setVideoUploadStatus({ phase: 'error', text: t('errorChannelVideoUploadFailedNoResponse') });
        }
        return;
      }

      setVideoUploadStatus({ phase: 'confirming' });
      const confirmRes = await fetchWithAuth(
        // story #4336 PR2 ②(까디르 codex) — 영상 확정은 요청 안이 DB + HEAD(15초)뿐이라 자기 표 줄(channelVideoConfirm) — 이미지 40초 예산을 빌리지 않는다.
        `/api/organizations/${orgId}/channel-posts/drafts/${draftId}/assets/video/confirm`,
        { timeoutMs: LONG_ROUTES.channelVideoConfirm.browserMs, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ object_path: uploadInfo.object_path }) },
      );
      if (!confirmRes.ok) {
        const body = await confirmRes.json().catch(() => null);
        const info = parseSitePostApiError(body);
        setVideoUploadStatus({ phase: 'error', text: describeChannelImageError(info, t), raw: info.raw });
        return;
      }
      // story #4336 PR2(PO 04:32Z) — 영상 확정은 작업화: 202 + 작업(id). 워커(1분 틱)가 받기 · MP4 파싱 · 새 버전을 마치면 작업 상태 보기로
      // 결과(영상)를 받는다. 실패 본문은 예전 확정 응답과 같은 모양이라 같은 문장을 고른다. 화면을 떠나면 묻기를 멈춘다(워커는 계속 — 다시 오면 초안에 반영돼 있음).
      const confirmJson = (await confirmRes.json().catch(() => null)) as { data?: BackgroundJob<{ video?: ChannelPostVideoResponse }> } | null;
      const queued = confirmJson?.data;
      const slowTimer = setTimeout(() => {
        setVideoUploadStatus((prev) => (prev.phase === 'confirming' ? { phase: 'confirming', slow: true } : prev));
      }, SLOW_JOB_NOTICE_MS);
      const finished = queued?.id
        ? await waitForBackgroundJob<{ video?: ChannelPostVideoResponse }>(orgId, queued.id, { signal: videoJobAbortRef.current.signal })
            .finally(() => clearTimeout(slowTimer))
        : (clearTimeout(slowTimer), null);
      if (queued?.id && finished === null) return;
      if (finished?.status === 'failed') {
        const info = parseSitePostApiError({ detail: finished.error?.detail });
        setVideoUploadStatus({ phase: 'error', text: describeChannelImageError(info, t), raw: info.raw });
        return;
      }
      const uploaded = finished?.result?.video;
      if (!uploaded) {
        // story #3575(⑤ 조건 1) — confirmRes.ok=true인데 본문에 .data가 없다 —
        // 마찬가지로 "응답 있음" 갈래.
        setVideoUploadStatus({
          phase: 'error',
          text: t('errorChannelVideoUploadFailedWithStatus', { status: confirmRes.status }),
          raw: JSON.stringify(confirmJson),
        });
        return;
      }
      setVideo({
        videoUrl: uploaded.video_url ?? '', durationSeconds: uploaded.duration_seconds,
        width: uploaded.width, height: uploaded.height, codec: uploaded.codec, originalBytes: uploaded.original_bytes,
      });
      // confirm이 새 버전을 만들며 재승인 게이트를 재오픈한다(handleImageFileSelected의
      // B1과 동형 이유) — draft/versions를 서버 값으로 통째로 교체한다.
      const [draftRes, versionsRes] = await Promise.all([
        fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}`).catch(() => null),
        fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/versions`).catch(() => null),
      ]);
      if (draftRes?.ok) {
        const draftJson = (await draftRes.json().catch(() => null)) as { data?: ChannelPostDraftDetail } | null;
        if (draftJson?.data) setDraft(draftJson.data);
      }
      if (versionsRes?.ok) {
        const versionsJson = (await versionsRes.json().catch(() => null)) as { data?: ChannelPostVersion[] } | null;
        if (versionsJson?.data) setVersions(versionsJson.data);
      }
      setVideoUploadStatus({ phase: 'idle' });
    } catch {
      // story #3575(⑤ 조건 1) — 예외가 여기까지 올라왔다는 것 자체가 "응답이
      // 없다"(fetch가 던지는 건 네트워크 단절류뿐 — HTTP 오류 상태는 throw하지
      // 않고 res.ok=false로 옴, JSON 파싱 실패는 이미 각 .catch(() => null)로
      // 흡수돼 있다) — 응답 없음 갈래.
      setVideoUploadStatus({ phase: 'error', text: t('errorChannelVideoUploadFailedNoResponse') });
    }
  };

  // story #3550(Phase2·풀스택, BE 2/2 #3910 계약 확定) — 삭제·재정렬 공용 후처리.
  // 둘 다 새 불변 버전을 만들어(#3291 규율) 그 버전에 남은/재배열된 이미지 전체를
  // 응답으로 돌려준다(delete/reorder 엔드포인트 자체가 list[ChannelPostImageResponse])
  // — confirm과 달리 추가 GET 없이 이 응답 하나로 images를 통째로 교체한다. 새 버전이
  // 곧 재승인 트리거(B1과 동형 이유)라 draft/versions도 같이 재조회한다.
  async function refreshDraftAndVersionsAfterImagesMutation() {
    const [draftRes, versionsRes] = await Promise.all([
      fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}`).catch(() => null),
      fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/versions`).catch(() => null),
    ]);
    if (draftRes?.ok) {
      const draftJson = (await draftRes.json().catch(() => null)) as { data?: ChannelPostDraftDetail } | null;
      if (draftJson?.data) setDraft(draftJson.data);
    }
    if (versionsRes?.ok) {
      const versionsJson = (await versionsRes.json().catch(() => null)) as { data?: ChannelPostVersion[] } | null;
      if (versionsJson?.data) setVersions(versionsJson.data);
    }
  }

  // 페드루 PO 確定(2026-09-06) — 위/아래 이동도 매번 「새 순서 그대로 전체 집합」을
  // 한 번에 보낸다(부분 재정렬 불허, BE가 422 CHANNEL_POST_IMAGE_REORDER_INVALID_SET
  // 로 거부). ImageAttachmentList는 인접 스왑 UI라 fromIndex/toIndex를 여기서 배열
  // 재배치로 풀어 image_id 전체 목록을 만든다.
  const handleReorderImage = async (fromIndex: number, toIndex: number) => {
    if (!orgId || toIndex < 0 || toIndex >= images.length) return;
    const reordered = [...images];
    const [moved] = reordered.splice(fromIndex, 1);
    if (!moved) return;
    reordered.splice(toIndex, 0, moved);
    setImagesActionInProgress(true);
    setImagesActionError(null);
    try {
      const res = await fetchWithAuth(
        `/api/organizations/${orgId}/channel-posts/drafts/${draftId}/assets/reorder`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image_ids: reordered.map((img) => img.image_id) }) },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const info = parseSitePostApiError(body);
        setImagesActionError({ text: describeChannelImageError(info, t), raw: info.raw });
        return;
      }
      const json = (await res.json().catch(() => null)) as { data?: ChannelPostImageResponse[] } | null;
      if (json?.data) setImages(json.data);
      await refreshDraftAndVersionsAfterImagesMutation();
    } catch {
      setImagesActionError({ text: t('errorChannelImageUploadFailed') });
    } finally {
      setImagesActionInProgress(false);
    }
  };

  const handleDeleteImage = async (index: number) => {
    if (!orgId) return;
    const target = images[index];
    if (!target) return;
    setImagesActionInProgress(true);
    setImagesActionError(null);
    try {
      const res = await fetchWithAuth(
        `/api/organizations/${orgId}/channel-posts/drafts/${draftId}/assets/${target.image_id}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const info = parseSitePostApiError(body);
        setImagesActionError({ text: describeChannelImageError(info, t), raw: info.raw });
        return;
      }
      const json = (await res.json().catch(() => null)) as { data?: ChannelPostImageResponse[] } | null;
      if (json?.data) setImages(json.data);
      await refreshDraftAndVersionsAfterImagesMutation();
    } catch {
      setImagesActionError({ text: t('errorChannelImageUploadFailed') });
    } finally {
      setImagesActionInProgress(false);
    }
  };

  // story #3402 PR2 ②-b(T7·AC5·AC10) — 발행. draft 상태를 재로드하지 않고 성공 응답
  // {permalink, external_id, published_at, version_id}(story f8f7cb0f 계약)을 그 자리에서
  // 병합한다 — site-posts처럼 별도 loadGate/loadPublication 훅이 없다(단건 GET 하나가
  // 이미 게이트+발행 상태를 같이 준다, story #3394/#3403 설계). publication_status를
  // 'published'로 직접 세팅하지 않는 이유: 서버가 "최신 버전"과 "가장 최근 published"
  // 두 축을 조인 축을 다르게 계산하므로(§4-2, story #3394 AC2) 화면이 그 판정을 흉내내지
  // 않는다 — 성공 응답 필드만 병합하고, 진짜 publication_status는 다음 로드/새로고침이
  // 정직하게 채운다(지어내지 않는다).
  // story #4336(PO 조건 2) — 즉시 발행 422와 워커가 명령에 남긴 오류 본문(`command_failure_detail`)이 같은 화면을 그리도록 한 곳에서.
  const presentPublishError = (info: SitePostApiErrorInfo) => {
    // story #3808(PR5c, 페드루 PO 確定 2026-09-12 — 라이브 회차 결함 처방) — 예산 초과(생성 비용·X 비용)는 submit과 같은
    // 구조화 배너(4값+통화). 통화를 모르면(축 GET이 실패/불완전) 배너를 접고 generic 문구로 폴백('KRW' 추정 금지).
    if (
      info.kind === 'generation_budget_exceeded'
      && typeof info.limitMinor === 'number' && typeof info.spentMinor === 'number'
      && typeof info.estimatedCostMinor === 'number' && typeof info.remainingMinor === 'number'
      && generationBudgetCurrency !== null
    ) {
      setGenBudgetExceeded({
        limitMinor: info.limitMinor, spentMinor: info.spentMinor,
        estimatedCostMinor: info.estimatedCostMinor, remainingMinor: info.remainingMinor,
        currency: generationBudgetCurrency,
      });
      return;
    }
    if (
      info.kind === 'api_usage_budget_exceeded'
      && typeof info.limitMinor === 'number' && typeof info.spentMinor === 'number'
      && typeof info.estimatedCostMinor === 'number' && typeof info.remainingMinor === 'number'
      && apiUsageBudgetCurrency !== null
    ) {
      setApiUsageBudgetExceeded({
        limitMinor: info.limitMinor, spentMinor: info.spentMinor,
        estimatedCostMinor: info.estimatedCostMinor, remainingMinor: info.remainingMinor,
        currency: apiUsageBudgetCurrency,
      });
      return;
    }
    // story #3402 PR2 ②-c(AC10) — CHANNEL_TEXT_TOO_LONG·CHANNEL_RATE_LIMITED는 값을 보간해 문장을 짓는다(doc §5 표).
    const text = info.kind === 'text_too_long' && info.maxLength != null && info.currentLength != null
      ? t('channelPostsTextTooLong', { max: info.maxLength, current: info.currentLength })
      : info.kind === 'rate_limited' && info.resetAt
        ? t('channelPostsRateLimitedUntil', { time: formatViewerScheduledAt(info.resetAt, displayTimezone).display })
        : info.humanMessageKey ? t(info.humanMessageKey) : (info.humanMessageFallback || t('publishFailed'));
    // story #3402 AC11(doc §5-1) — "막혔다"(왜, text)와 "밖으로 나갔다"(externalImpact)
    // 는 뭉치면 안 되는 별개 사실이다. 페드루 PO 블로커 판정(2026-09-04 06:17Z) —
    // 판정 축은 http_status 숫자가 아니라 info.kind다(500/503/504·BFF 400·미지
    // 코드는 parseSitePostApiError가 이미 kind='unknown'으로 fail-closed해 둠 —
    // describeExternalImpact가 그 kind를 그대로 읽어 "모른다"를 "안 나갔다"로
    // 단정하지 않는다).
    setPublishResult({ type: 'error', text, raw: info.raw, externalImpact: describeExternalImpact(info.kind) });
  };

  const handlePublish = async () => {
    if (!orgId || !draft || !canPublish || blockedByCommandInFlight) return;
    setPublishing(true);
    setPublishResult(null);
    setCancelPublishResult(null);
    setGenBudgetExceeded(null);
    setApiUsageBudgetExceeded(null);
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/publish`, { timeoutMs: LONG_ROUTES.channelPublishNow.browserMs, method: 'POST' });
      if (res.ok) {
        const json = (await res.json().catch(() => null)) as
          { data?: { permalink?: string; external_id?: string; published_at?: string; scheduled?: boolean; scheduled_at?: string; publication_id?: string | null; processing?: boolean } } | null;
        const { permalink, external_id, published_at, scheduled, scheduled_at, publication_id, processing } = json?.data ?? {};
        // story #3414(PR#3769, 아직 리뷰중 — 계약은 그 PR 스키마 기준) — scheduled=true면
        // 이 요청은 command만 만들고 실제 발행은 워커가 나중에 한다. permalink/
        // published_at 셋 다 null인 게 정상이라, 그 null을 "발행됨"으로 그리면 안 된다
        // (모르는 것을 아는 것처럼 안 보여준다 — 이 파일 전체를 관통하는 AC2 규율과 같은
        // 축). scheduled 분기를 permalink 존재 분기보다 먼저 검사한다.
        if (scheduled) {
          setPublishResult({ type: 'scheduled', scheduledAt: scheduled_at });
        } else if (processing) {
          // story #3539(PO 確定 2026-09-06, §17-15와 같은 자리) — IMAGE 컨테이너가
          // 비동기라 즉시 요청도 이 응답 시점엔 아직 안 끝났을 수 있다(620beefc AC5).
          // permalink/published_at/publication_id 전부 null인 게 «정상»이지 실패가
          // 아니다 — 실패 문구 0, draft.processing_kind='awaiting_container'만
          // 병합해 기존 §17-15 오버레이(:1371 부근, GET 재조회로 서버가 이미 그릴
          // 줄 아는 바로 그 얼굴)가 재로드 없이 같은 마운트에서 즉시 선다(3525와
          // 같은 "즉시 반영" 클래스 — 새 문구 0). command_status도 'pending'으로
          // 같이 병합한다 — BE가 이 응답을 내는 그 분기에서 command.status를 항상
          // "pending"으로 세팅한다(channel_posts.py 실측, 구조적으로 보장) — 안
          // 하면 blockedByCommandInFlight가 옛 값을 그대로 들고 있어 오버레이는
          // "처리 中"이라면서 발행 버튼은 눌리는 이 스토리의 원 사고(사람이 다시
          // 눌러 CHANNEL_PUBLISH_IN_PROGRESS로 꼬이는 것)가 그대로 재현된다(AC1
          // "발행 버튼은 오버레이 규칙대로").
          // story #4336 — 즉시 발행도 이제 워커가 돌린다: 응답은 «발행 중»(processing)뿐이라 같은 모양으로 'publishing'을 병합하고,
          // 아래 폴링이 초안을 다시 읽어 발행됨 카드 · 실패 배지로 넘어간다.
          setPublishResult(null);
          setDraft((prev) => prev && { ...prev, processing_kind: 'publishing', command_status: 'pending' });
        } else if (published_at) {
          // story #4264(까디르 codex P1 · PO 17:33Z) — 게시 뒤 permalink 조회가 실패하면 BE는 게시 성공 · id 보존 · permalink만
          // 비워 준다(X username 없음도 같은 모양). 예전 조건(permalink && published_at)은 그 성공을 «발행 실패»로 그렸다 —
          // 성공 판정은 published_at, 링크 행은 permalink가 있을 때만(발행됨 카드가 이미 그 조건으로 그린다).
          setPublishResult({ type: 'success' });
          // story #3525(PO 確定 ③) — publication_id도 permalink 등과 같은 병합 대상
          // (BE #3525가 publish 응답에 이 필드를 추가) — 재로드 없이도 발행됨 카드가
          // draft.publication_id 조건 하나로 즉시 열린다.
          setDraft((prev) => prev && { ...prev, permalink: permalink ?? null, external_id, published_at, publication_status: 'published', publication_id: publication_id ?? prev.publication_id });
        } else {
          setPublishResult({ type: 'error', text: t('publishFailed'), raw: JSON.stringify(json) });
        }
      } else {
        const body = await res.json().catch(() => null);
        const info = parseSitePostApiError(body);
        // story #3808(PR5c, 페드루 PO 確定 2026-09-12 — 라이브 회차 결함 처방) —
        // 즉시 발행 버튼도 예산 초과(생성 비용·X 비용)를 만나면 submit과 같은
        // 구조화 배너(4값+통화)를 그린다 — 그 전엔 이 버튼 경로가 이 두 코드를
        // 특별취급 안 해 generic "발행에 실패했습니다"만 보여줬다(humanMessageKey가
        // 둘 다 빈 문자열이라). 통화를 모르면(축 GET이 실패/불완전) 배너를 접고
        // generic 문구로 폴백(submit과 동형 규율, 'KRW' 추정 금지).
        // story #3402 PR2 ②-c(AC10) — CHANNEL_TEXT_TOO_LONG·CHANNEL_RATE_LIMITED는
        // api-error.ts가 max_length/current_length·reset_at을 실어만 오고 문구 조립은
        // 소비부 몫으로 남겨 둔 코드다(doc §5 표 — 「500자 한도인데 517자입니다」·
        // 「내일 09:00 이후 가능합니다」는 값을 실제로 보간해야 하는 문장이라 정적
        // 번역키 하나로 못 담는다). 나머지 코드는 기존 humanMessageKey/fallback 체인
        // 그대로.
        // story #4264(유나 4632 · PO 처방) — 서버가 needs_check로 거절했으면(어댑터 0) 이 화면도 곧바로 잠금 상태로(목록을 다시
        // 불러오기 전에 또 누르지 않게 — 회색 잠금 줄이 상태를 말한다). 빨간 알림은 **일어난 일**만(유나 재검 02:05Z): BE 409 문장과
        // 같은 «다시 보내지 않았어요». 외부 영향 줄은 없다 — 이번 요청은 어댑터를 안 불렀으니 «나갔는지 모름 · 다시 시도»(unknown
        // 폴백)는 사실과 다르다.
        if (info.kind === 'publish_needs_check') {
          // story #4290(까디르 QA ②) — 409가 싣는 사실(거절된 명령 id · 실제 상태 · 서버 한 판정 `command_retryable`)을 그대로 쓴다 —
          // 화면이 dead_letter · 재시도 가능을 지어내지 않는다(pending/in_progress + needs_check면 서버는 false · 재시도 404).
          type RefusedCommand = { command_id?: string; command_status?: string; command_retryable?: boolean };
          const refused = ((body as { error?: RefusedCommand; detail?: RefusedCommand } | null)?.error
            ?? (body as { detail?: RefusedCommand } | null)?.detail) ?? null;
          setDraft((prev) => prev && {
            ...prev, failure_kind: 'needs_check',
            command_status: refused?.command_status ?? prev.command_status,
            command_retryable: refused?.command_retryable === true,
            command_id: refused?.command_id ?? prev.command_id,
          });
          setPublishResult({
            type: 'error',
            text: t('channelPostsPublishRefusedNeedsCheck', { cta: t('channelPostsFailureCheckedRetryCta') }),
            raw: info.raw,
          });
          return;
        }
        presentPublishError(info);
      }
    } catch {
      // 네트워크 예외(fetch 자체가 throw) — 요청이 실제로 Threads까지 갔는지 여부를
      // 이 지점에서 알 수 없다(전송 도중 끊겼을 수도, 응답만 못 받았을 수도 있다) —
      // 'unknown'으로 fail-closed(위와 같은 축).
      setPublishResult({ type: 'error', text: t('publishFailed'), externalImpact: 'unknown' });
    } finally {
      setPublishing(false);
      // story #3808(PR5b-2, 페드루 PO 確定 2026-09-12) — 스레드는 성공·부분실패
      // 둘 다 draft.thread_segments를 다시 읽어야 상태 낱말이 정직해진다(단일
      // 발행처럼 응답 필드 몇 개만 병합해 흉내내지 않는다 — §4-2 원칙과 동형,
      // 신규 필드 병합 로직 0). threadMaxSegments>0(어댑터가 스레드 지원)일
      // 때만 — 나머지 채널은 기존 그대로 왕복 0회 유지.
      if (threadMaxSegments > 0) void refreshDraftAndVersionsAfterImagesMutation();
    }
  };

  // story #3426 ①-c(BE #3419) — 예약 취소. 성공하면 command_status를 로컬로 'cancelled'
  // 로 갱신(리로드 없이, §17-10 "취소됨" 오버레이) — doc AC4. 실패는 ①-d가 채운 오류
  // 6종 labelKey(사람 말) 체인을 통과한다 — PUBLICATION_COMMAND_NOT_CANCELLABLE만
  // current_status를 실어 조립(아래).
  const handleCancelScheduled = async () => {
    if (!orgId) return;
    setCancelScheduledConfirmOpen(false);
    setCancellingScheduled(true);
    setCancelScheduledResult(null);
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/cancel-scheduled`, { method: 'POST' });
      if (res.ok) {
        setCancelScheduledResult({ type: 'success' });
        setDraft((prev) => prev && { ...prev, command_status: 'cancelled' });
      } else {
        const body = await res.json().catch(() => null);
        const info = parseSitePostApiError(body);
        // story #3426 ①-d — PUBLICATION_COMMAND_NOT_CANCELLABLE은 current_status를 실어
        // "이미 {status} 상태입니다"를 조립한다(labelKey는 일부러 비움, TEXT_TOO_LONG과
        // 같은 패턴). §17-10①의 한글 라벨표(대기 중/보내는 중/…)로 옮기는 건 이 조각
        // 스코프 밖 — 지금은 서버 enum 값을 그대로 보간(레이스에서만 뜨는 방어적 경로라
        // 드묾, 후속에서 라벨 매핑 추가 가능).
        const text = info.kind === 'command_not_cancellable' && info.currentStatus
          ? t('channelPostsCommandNotCancellable', { status: info.currentStatus })
          : info.humanMessageKey ? t(info.humanMessageKey) : (info.humanMessageFallback || t('channelPostsCancelScheduledFailed'));
        setCancelScheduledResult({ type: 'error', text, raw: info.raw });
      }
    } catch {
      setCancelScheduledResult({ type: 'error', text: t('channelPostsCancelScheduledFailed') });
    } finally {
      setCancellingScheduled(false);
    }
  };

  // story #3426 ①-c(BE #3419, 페드루 PO 정정 2026-09-04 08:40Z) — 회수(Threads 실 삭제,
  // 되돌릴 수 없다). 성공하면 서버가 다음 로드에서 줄 값과 같은 모양으로 로컬을 미러한다
  // — publication_status='unpublished'·published_at=null·permalink=null(아래), 오버레이
  // "회수됨"이 뜬다(doc §17-10②). "배너만"은 반쪽짜리였다 — 지금은 5상태 파생과
  // 정확히 같은 값으로 갱신한다(지어내지 않는다).
  const handleUnpublish = async () => {
    if (!orgId) return;
    setUnpublishConfirmOpen(false);
    setUnpublishing(true);
    setUnpublishResult(null);
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/unpublish`, { method: 'POST' });
      if (res.ok) {
        // 페드루 PO 정정(2026-09-04 08:40Z) — 회수는 «별도 설계»가 아니라 서버 의미를
        // 그대로 미러하면 정해진다: 다음 로드에서 서버가 줄 값과 같은 모양으로 로컬을
        // 맞춘다(publication_status='unpublished'·published_at=null·permalink=null,
        // external_id는 응답 값을 그대로 — 보존이 아니라 응답이 주는 값 사용).
        const body = (await res.json().catch(() => null)) as { data?: { external_id?: string | null } } | null;
        setUnpublishResult({ type: 'success' });
        setDraft((prev) => prev && {
          ...prev, publication_status: 'unpublished', published_at: null, permalink: null,
          external_id: body?.data?.external_id ?? null,
        });
      } else {
        const body = await res.json().catch(() => null);
        const info = parseSitePostApiError(body);
        // story #3426 ①-d(doc §17-11) — CHANNEL_SCOPE_INSUFFICIENT는 편집 화면이 이미
        // connection 응답(unpublish_blocked_reason)으로 버튼을 막아 두는 정상 경로라
        // 여기 오는 건 레이스(그 사이 스코프가 바뀜) 방어다 — 같은 §17-11 role 분기
        // 정본 문구를 그대로 재사용(labelKey는 비워 둠, KNOWN_ERRORS 주석 참고).
        // story #3458 — channelPostsUnpublishScopeInsufficientOwner엔 이제 <link> 태그가
        // 있다(버튼 밖 사유줄 자리는 t.rich로 실 링크를 그린다) — 여기는 plain string
        // 상태(unpublishResult.text)라 JSX를 못 담는다. plain t()는 태그를 못 지워
        // FORMATTING_ERROR로 키 이름 자체가 새 버린다(실측) — t.markup으로 태그만
        // 벗기고 문구는 그대로 얻는다(next-intl 정식 API, 결과가 string).
        const text = info.kind === 'scope_insufficient'
          ? (role === 'owner'
            ? t.markup('channelPostsUnpublishScopeInsufficientOwner', { link: (chunks) => chunks })
            : t('channelPostsUnpublishScopeInsufficientNonOwner'))
          : info.humanMessageKey ? t(info.humanMessageKey) : (info.humanMessageFallback || t('channelPostsUnpublishFailed'));
        setUnpublishResult({ type: 'error', text, raw: info.raw });
      }
    } catch {
      setUnpublishResult({ type: 'error', text: t('channelPostsUnpublishFailed') });
    } finally {
      setUnpublishing(false);
    }
  };

  // story #3614(AC1·AC3, 페드루 PO 確定 2026-09-07) — 「변경 요청 뒤 재상신」만 있던
  // 작성자의 유일한 다음 행동에 「폐기」를 더한다. handleUnpublish와 동형 패턴(로컬
  // 상태를 서버 응답 모양으로 직접 맞춘다 — 재조회 없이 즉시 반영, §3-2 원칙).
  const handleWithdraw = async () => {
    if (!orgId) return;
    setWithdrawConfirmOpen(false);
    setWithdrawing(true);
    setWithdrawResult(null);
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/withdraw`, { method: 'POST' });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { data?: { status?: string; gate_status?: string | null } } | null;
        setWithdrawResult({ type: 'success' });
        setDraft((prev) => prev && {
          ...prev, draft_status: body?.data?.status ?? 'withdrawn',
          gate_status: body?.data?.gate_status ?? prev.gate_status,
          // story #3614 CHANGES — can_withdraw도 서버 응답 모양으로 맞춘다(성공
          // 직후 재조회 없이 버튼이 사라지려면 이 필드가 로컬에서도 꺼져야 한다).
          can_withdraw: false,
        });
      } else {
        const body = await res.json().catch(() => null);
        const info = parseSitePostApiError(body);
        setWithdrawResult({
          type: 'error',
          text: info.humanMessageKey ? t(info.humanMessageKey) : (info.humanMessageFallback || t('channelPostsWithdrawFailed')),
          raw: info.raw,
        });
      }
    } catch {
      setWithdrawResult({ type: 'error', text: t('channelPostsWithdrawFailed') });
    } finally {
      setWithdrawing(false);
    }
  };

  // story f061c1a3(#3422 AC3 잔여) — dead_letter 수동 재시도·needs_check 2단계 확認 뒤 재시도. 성공하면 로컬로 짐작해 만들지 않고 단건 GET을
  // 다시 불러 서버가 낸 command_status로 배지를 갱신한다(§3-2 "지어내지 않는다").
  // story #4266 — 결과가 무엇이든 확인 창을 닫고 결과 줄로 보인다(예전엔 실패면 창이 열린 채 · 오류 줄이 오버레이 뒤). 404(재시도 대상 아님)는
  // 서버 원문 대신 상태를 다시 읽고 로케일 문장 · 그 밖의 실패도 로케일 문장(공용 postPublicationRetry).
  // 까디르 codex 4634 P2① — 다시 읽기 성공 여부를 돌려준다(실패면 이전 초안 그대로 · 결과 줄이 «다시 불러오지 못했어요»를 말한다).
  // story #4290 — 다시 읽은 서버 판정(`command_retryable`)도 돌려줘 404 뒤 결과 줄을 그 값으로 고른다(withReload).
  const reloadDraft = async (): Promise<ReloadOutcome> => {
    const draftRes = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}`);
    if (!draftRes.ok) return false;
    const draftJson = (await draftRes.json().catch(() => null)) as { data?: ChannelPostDraftDetail } | null;
    if (!draftJson?.data) return false;
    setDraft(draftJson.data);
    return { retryable: draftJson.data.command_retryable === true };
  };
  const handleRetry = async () => {
    if (!orgId || !draft?.command_id) return;
    setRetrying(true);
    setRetryResult(null);
    try {
      const result = await postPublicationRetry(
        `/api/organizations/${orgId}/channel-posts/publication-commands/${draft.command_id}/retry`,
      );
      setRetryConfirmOpen(false);
      setRetryChecklistConfirmed(false);
      setRetryResult(await withReload(result, reloadDraft));
    } finally {
      setRetrying(false);
    }
  };

  const handleCancelPublish = async () => {
    if (!orgId) return;
    setCancellingPublish(true);
    setCancelPublishResult(null);
    try {
      const res = await fetchWithAuth(`/api/organizations/${orgId}/channel-posts/drafts/${draftId}/cancel-publish`, { method: 'POST' });
      if (res.ok) {
        setCancelPublishResult('success');
        await reloadDraft();
      } else if (res.status === 409) {
        // 이미 집혀 공급자 호출이 시작됐다 — 결과는 이 화면에 뜬다(취소하지 않음).
        setCancelPublishResult('too_late');
        await reloadDraft();
      } else {
        setCancelPublishResult('failed');
      }
    } catch {
      setCancelPublishResult('failed');
    } finally {
      setCancellingPublish(false);
    }
  };

  // story #4336(PO 조건 2) — 워커가 명령에 남긴 오류 본문이면 즉시 발행 422와 같은 배너 · 문장을 그린다(초안을 읽을 때마다).
  const failureDetail = draft?.command_failure_detail ?? null;
  const failureDetailKey = failureDetail ? JSON.stringify(failureDetail) : null;
  const presentPublishErrorRef = useRef(presentPublishError);
  useEffect(() => {
    presentPublishErrorRef.current = presentPublishError;
  });
  useEffect(() => {
    if (!failureDetailKey) return;
    presentPublishErrorRef.current(parseSitePostApiError({ error: JSON.parse(failureDetailKey) as Record<string, unknown> }));
  }, [failureDetailKey, generationBudgetCurrency, apiUsageBudgetCurrency]);

  // story #4336 — 발행은 워커(cron)가 돌린다: «발행 중»(publishing) · 컨테이너 대기인 동안 초안을 다시 읽어 결과로 넘어간다.
  // 서버가 결과를 적으면 processing_kind가 null로 바뀌어 폴링이 멈춘다.
  const awaitingWorker = isAwaitingPublishWorker(draft?.processing_kind);
  const reloadDraftRef = useRef(reloadDraft);
  useEffect(() => {
    reloadDraftRef.current = reloadDraft;
  });
  useEffect(() => {
    if (!awaitingWorker) return;
    const timer = setInterval(() => {
      void reloadDraftRef.current();
    }, PUBLISH_WORKER_POLL_MS);
    return () => clearInterval(timer);
  }, [awaitingWorker]);

  const displayTimezone = useViewerTimeZone(); // story #4443 PR2b — the viewer's zone (null until known) · before the early returns (hooks)
  if (loading) {
    return <div className="mx-auto w-full max-w-2xl space-y-4 p-6" data-testid="channel-post-edit-loading" />;
  }
  // story #3673(유나 #4016 적기만 ①) — role/aria-live/aria-atomic을 여기서
  // 재선언하지 않는다. Alert(components/ui/alert.tsx)가 variant="destructive"
  // 이면 이미 role="alert" aria-live="assertive" aria-atomic="true"를 기본
  // 유도한다(getAlertRole/getAlertAriaLive) — content/[draftId]가 이 셋을
  // 문자열로 복붙해 온 것과 이 화면이 role만 붙인 것 둘 다 "화면별 재선언"이라
  // AC2 위반. 공용 컴포넌트의 기본값 하나로 두 화면이 저절로 같은 층이 된다.
  if (notFound) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-3 p-6">
        <ErrorState title={t('editNotFound')}>
          {/* story #3667(3662 후속, 유나 #4016 적기만 ②) — 링크로 들어와 404/403을
              읽은 사용자에게 «나가는 길» 하나(막다른 길 클래스, 3650과 같은 결).
              새 낱말 0 — channel-posts/calendar 페이지가 이미 쓰는 키 재사용. */}
          <Link href={flatHref('/content/channel-posts')} className="text-sm font-medium text-primary underline">
            {t('channelPostsCalendarBackToListCta')}
          </Link>
        </ErrorState>
      </div>
    );
  }
  if (forbidden) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-3 p-6">
        <ErrorState title={t('editForbidden')}>
          <Link href={flatHref('/content/channel-posts')} className="text-sm font-medium text-primary underline">
            {t('channelPostsCalendarBackToListCta')}
          </Link>
        </ErrorState>
      </div>
    );
  }
  if (loadError || !draft) {
    return (
      <div className="mx-auto w-full max-w-2xl p-6">
        <ErrorState title={t('editLoadFailed')} onRetry={() => setReloadTick((n) => n + 1)} />
      </div>
    );
  }

  // 카디르 QA(2026-09-04, 유나 정밀화) — 승인 카드가 5상태를 raw gate_status로 직접
  // 인라인 삼항 판정하면 목록(page.tsx, deriveChannelPostView 사용)과 5상태 파생이
  // 두 벌이 된다(같은 값을 두 곳에서 각자 만들면 하나만 고쳐질 위험). 목록과 똑같이
  // deriveChannelPostView를 통과시켜 AC2(hasPublishedSitePost===undefined일 때 status
  // 자체를 비우는 fail-safe)가 편집 화면에도 그대로 따라오게 한다.
  //
  // ⚠️실측 함정(자체 발견, 테스트가 잡음) — `gateStatus`를 "pending/approved/rejected가
  // 아니면 undefined"로만 매핑하면 "키가 아예 없다"(모른다)와 "gate_status===null"(진짜
  // 게이트 없음)이 똑같이 undefined가 되어 deriveContentPostStatus가 둘 다 'draft'로
  // 뭉갠다 — AC2가 지키려는 바로 그 구별이 여기서 사라진다. 목록(page.tsx)의
  // hasGateContract 가드와 동형으로, 키 자체가 없으면 파생을 아예 부르지 않는다.
  const hasGateContract = 'gate_status' in draft;
  const view = hasGateContract
    ? deriveChannelPostView({
        gateStatus: draft.gate_status === 'pending' || draft.gate_status === 'approved' || draft.gate_status === 'rejected'
          ? draft.gate_status : undefined,
        reapprovalRequired: draft.reapproval_required ?? undefined,
        sealedBodySha256: draft.sealed_content_sha256 ?? undefined,
        currentBodySha256: draft.body_sha256,
        // 페드루 PO 리뷰 nit(2026-09-04) 조사 중 자체 발견 — published_body_sha256이
        // 인터페이스엔 있었는데 view 계산에 실제로 안 넘어가고 있었다. 그러면
        // isRepublish(재승인 뒤 재발행 CTA)가 이 화면에서 절대 안 켜진다(hasUnpublishedApproval
        // 이 input.publishedBodySha256!==undefined를 요구하는데 항상 undefined로 들어갔으므로).
        publishedBodySha256: draft.published_body_sha256 ?? undefined,
        publicationStatus: draft.publication_status ?? undefined,
        errorCode: draft.error_code,
        publishedAt: 'published_at' in draft ? draft.published_at : undefined,
      })
    : { status: undefined, publishable: false, partialSuccess: false, publicationFailed: false, errorCode: undefined, unpublished: false, isRepublish: undefined, blockedReason: undefined };

  // story #3402 PR2 ②-a(doc §5·AC5) — 발행/발행 취소 버튼 게이팅(API 배선은 ②-b).
  // canPublish는 site-posts(content/[draftId]/page.tsx::canPublish)와 동형으로 role
  // 제약이 아니라 view.publishable(업무 상태) 그대로다 — "승인된 최신 버전에서만
  // 발행할 수 있다"는 판단은 게이트/봉인 일치 여부이지 누구인지가 아니다. 사유 렌더도
  // site-posts와 동형(story #3568 정정 — 이전엔 canPublish만 동형이고 사유 렌더가
  // SEAL_MISSING→기본 두 갈래뿐이라 안 따라갔다: 발행 성공 뒤 "승인된 최신 버전에서만…"
  // 오문구가 뜨는 결함이었다). canUnpublish
  // 만 site와 동일하게 role===owner|admin으로 좁힌다(발행 취소는 더 무거운 되돌릴 수
  // 없는 행동 — settings/page.tsx·org-members-section.tsx와 같은 role 소스 재사용,
  // 새 조회 안 만듦). 이 화면 자체가 사람 전용(에이전트에게 화면 없음, AC14)이라
  // "휴먼 게이팅"의 실체는 이 owner/admin 세분화다.
  // story #3808(PR5b-2 CHANGES) — 스레드 부분 실패는 view.publishable(헤드 기준
  // body-unchanged 방어망)의 판단 범위 밖 사실이라 OR로 덧연다(방어망을 느슨하게
  // 만드는 게 아니라, 애초에 그 방어망이 답할 질문이 아닌 경우를 별도 축으로 열어
  // 주는 것 — 비스레드 채널·스레드 완주 상태는 기존 판정 그대로 무변).
  const canPublish = view.publishable || isThreadPartialFailure;
  const canUnpublish = role === 'owner' || role === 'admin';

  // story #3426(BE #3419, doc §17-10/§17-11) — 예약 취소는 command_status가 대기·멈춤
  // 상태일 때만(그 외는 이미 나갔거나 끝난 것 — 취소할 대상이 없다). role 게이팅은
  // canUnpublish와 같은 축(owner/admin — 되돌릴 수 있는 파괴적 전환이라 발행보다 한 단계
  // 더 좁다, cancel-scheduled BFF 그라운딩 그대로).
  const cancellableCommandStatuses = new Set(['pending', 'blocked', 'dead_letter']);
  const showCancelScheduled = !!draft.command_status && cancellableCommandStatuses.has(draft.command_status);
  const canCancelScheduled = canUnpublish;

  // 회수 버튼 — 발행됨 상태 + 연결이 이 채널의 회수를 지원(can_unpublish) + 연결
  // «상태»가 active(story #3458 — 토큰 만료 등은 can_unpublish와 다른 축, 정본
  // 3653a18c §3) + role 게이팅. unpublishGate===undefined(연결 조회 전/실패)면
  // "모른다"로 두고 버튼을 비활성화한다(§3-2와 같은 축 — 모르는 것을 근거로 허용하지
  // 않는다, fail-closed).
  // story #3614 CHANGES(유나 재판정, 페드루 PO 채택 2026-09-07) — 이웃 can_unpublish와
  // 같은 정책: 권한 없으면 버튼 자체를 안 그린다(그렸다가 403을 내는 이중 정책 금지).
  // 서버가 (원저자 또는 org owner/admin) ∧ 미발행 ∧ 미폐기를 전부 계산한
  // can_withdraw 하나만 본다 — FE가 org_id/author를 직접 비교하지 않는다.
  const showWithdraw = draft.can_withdraw === true;
  const showUnpublish = draft.publication_status === 'published';
  const canUnpublishNow = canUnpublish && unpublishGate?.canUnpublish === true && unpublishGate?.connectionStatus === 'active';

  // story #3422 B4(페드루 PO, 2026-09-04 13:26Z, code-review "auto_retry 아래 발행
  // 버튼 활성"과 같은 자리) — command_status가 blocked(연결 문제)면 새 발행/예약 상신을
  // 막는다 — 고쳐야 할 것이 따로 있는데 사람이 또 시도하면 서버와 경합하거나 헛수고다.
  // dead_letter는 이 집합에 일부러 안 넣는다 — 재시도 «클릭» 배선(story f061c1a3, BE
  // command_id 노출 뒤) 前까지는 발행 버튼이 dead_letter의 유일한 수동 재시도 경로다
  // (지금 막으면 아예 되살릴 방법이 없어진다).
  //
  // story #3808(배포 81 라이브 회차 실 결함, 페드루 PO 정정 決定 2026-09-12
  // 19:28Z — 「누가 정한 시각인가」축) — pending 그 자체는 더 이상 이 집합에
  // 안 넣는다. pending은 두 다른 사실을 가리킬 수 있다: ①사람이 정한 예약
  // (scheduled_at 미도래) — 편집기는 이 상태를 정보성으로 잠근다(«예약 게시
  // 예정»류 사실 표시). BE `POST .../publish`는 이 상태에서도 거절하지
  // 않는다(멱등 200, 같은 command_id — story cfc1a55a AC4의 기존 계약: 게이트
  // 승인 순간 이미 command가 자동 생성되므로 "첫 확인"과 "재요청"을 서버가
  // 구별할 신호도 이유도 없다, PO 판정). FE 잠금(정보 표시)과 BE 200(아무것도
  // 안 바뀜)은 같은 사실의 두 표현이지 모순이 아니다. ②시스템이 정한 backoff
  // (transient 실패 뒤 next_retry_at) — 이건 사람의 즉시 재시도를 잠그면 안
  // 된다(AC3 「부분 성공 뒤 즉시 재시도」 계약).
  //
  // story #3808 CHANGES 2(페드루 PO 지적 2026-09-12 19:05Z) — 존재 여부(!!scheduled_
  // at)만 보면 예약 시각이 «지난 뒤»(워커가 이미 시도해 백오프로 넘어간 뒤)에도
  // scheduled_at 자체는 non-null로 남아(재승인 前까진 안 바뀐다, 명시 재상신만
  // 이 값을 바꾸고 그 순간 옛 pending command를 즉시 void — 그라운딩 확認) FE가
  // 계속 정보성 잠금을 보여 주는 오류가 났었다 — 「미래」 축(scheduledAtPassed)
  // 으로 정확히 맞춘다.
  const isScheduledPending = draft.command_status === 'pending' && !!draft.scheduled_at && !scheduledAtPassed;
  const blockedByCommandInFlight = draft.command_status === 'blocked' || isScheduledPending;
  // story #3815(페드루 PO CHANGES 2, 2026-09-12 17:58Z) — 게이트 자체(훅 호출)는
  // 위 `if (loading) return` 이전에 있다(훅 규칙 — 조건부 return 뒤에 훅을 못
  // 둔다). 여기선 그 결과만 derived 상수로 조합한다.
  const blockedByReasonReset = !!draft.command_reason_reset_at && !reasonResetPassed;
  // 유나 재판정(2026-09-04 13:37Z, #3808 정정으로 축 갱신) — blocked·예약-pending을
  // 한 문장에 묶으면 절반은 틀린 지시가 된다. command_status만이 아니라 위 축으로
  // 정확히 갈라 서로 다른 문장을 낸다(backoff-pending은 이 잠금 문구 대상이 아니다 —
  // FailureActionBadge의 「{시각}에 자동으로 다시 시도합니다」가 그 상태의 안내를 전담).
  // story #4305(유나 확정) — blocked라도 조직 «외부 발행 일시 중지»면 연결 문장이 아니라 일시 중지 문장 — 새 키 없이 발행 409와 같은
  // `errorExternalPublishPaused`(«… 승인·예약은 그대로예요»까지 · 상신 자리에서 필요한 안심). 연결 화면 링크 없음.
  // story #4305(유나 확정) — 발행 영역 줄 세 갈래(blockedReason 한 판정): 연결 = 연결 문장(링크) · 일시 중지 = errorExternalPublishPaused ·
  // 사유 모름 = 중립 문장(«발행 · 예약 상신»이 왜 비활성인지는 늘 버튼 밖에 보인다 — 줄을 빼지 않는다).
  const blockedReasonNow = blockedReason(draft.command_status, draft.failure_kind);
  const commandInFlightReasonKey = blockedReasonNow
    ? BLOCKED_REASON_LINE_KEYS[blockedReasonNow] : 'channelPostsCommandInFlightReasonScheduled';

  // story #3422 B3(페드루 PO, 2026-09-04 13:14Z) — FailureActionBadge가 정의만 있고
  // 이 화면엔 mount 안 돼 있던 갭(#3422 AC3). deriveFailureAction 입력은 목록/캘린더와
  // 동형(failure-action.ts 우선순위 진리표 그대로 재사용 — 화면이 갈래를 다시 안 짠다).
  const failureAction = deriveFailureAction({
    commandStatus: draft.command_status as CommandStatus | null | undefined,
    failureKind: draft.failure_kind,
    nextRetryAt: draft.next_retry_at,
    reasonCode: draft.command_reason_code,
    reasonResetAt: draft.command_reason_reset_at,
    processingKind: draft.processing_kind,
    retryable: draft.command_retryable ?? null,
  });
  // story #3402 갭(PO 채택 ㉡, 2026-09-10) — BE가 needs_check를 즉시 dead_letter로
  // 접어(publication_command.py:695-698) kind==='needs_check' 갈래가 라이브에서
  // 도달 불가였다. dead_letter 안에서도 needsRecheck면 같은 2단계 관문(체크 前
  // 확認 버튼 비활성)을 쓴다 — 아래 ConfirmDialog 세 자리가 이 값 하나로 갈린다.
  const isNeedsCheckGate = failureAction?.kind === 'needs_check'
    || (failureAction?.kind === 'dead_letter' && failureAction.needsRecheck);

  // B2(페드루 PO, 2026-09-04 13:27Z·code-review 지적) — 이미지 업로드가 confirm까지
  // 끝나기 전에 저장/상신을 누르면 두 흐름이 독립적으로 각자 새 버전을 만들어 경합한다
  // (나중에 끝나는 재조회가 먼저 것을 조용히 덮어써 이미지 첨부나 텍스트 수정이 사라진
  // 것처럼 보인다). 업로드가 진행 중인 동안은 저장/즉시 상신/예약 상신을 막는다.
  const imageUploadInProgress = imageUploadStatus.phase === 'requesting_url'
    || imageUploadStatus.phase === 'uploading' || imageUploadStatus.phase === 'confirming';

  // story #3556(B2와 동형 이유, §17-23③) — 영상 업로드 中엔 저장/상신을 막는다.
  const videoUploadInProgress = videoUploadStatus.phase === 'requesting_url'
    || videoUploadStatus.phase === 'uploading' || videoUploadStatus.phase === 'confirming';

  // story #3575(유나 §17-23④ 정정 2026-09-06, PO 確定) — 영상이 있으면 이 구역은
  // 「이미지 N장」이 아니라 그 영상의 «커버 1장»이다. BE도 커버=1장·교체
  // (images.py 커버 confirm 경로)라 어긋난 쪽은 화면이었다 — imageSpec.maxCount를
  // 그대로 쓰지 않고 영상 유무로 가른 상한을 쓴다(3564의 "가득 참" 문장·개수
  // 태그 기계가 이 값 하나만 바꾸면 「1 / 1장」·1장 사유로 자동으로 맞아떨어진다,
  // 새 문장 0).
  const effectiveImageMaxCount = video ? 1 : (imageSpec?.maxCount ?? 0);

  // story #3575(PO 確定 ① · 유나 §17-23④ 정정 도착 뒤 낱말 확定 — 지금은 구조만) —
  // 영상 없는 상태에서 이미지가 이미 2장 이상이면 영상 첨부가 그 이미지들을
  // 조용히 버리는 행동이 된다(BE는 첫 장만 커버로 carry — 3574). 화면이 먼저
  // 막는다: 이미지를 1장 이하로 줄이면 같은 마운트에서 재활성(3564 해제 경로
  // 규율과 동형 — 별도 상태 없이 매 렌더 images.length로 판정).
  const videoTriggerBlockedByImages = !video && images.length >= 2;

  // story #3538(BE #3886, 유나 §17-16⑤ PO 確定) — 이미지 필수 채널(image_required)인데
  // 이미지가 없으면 상신·예약 상신이 서버에서 422로 막힌다(§7 「필수값 빈칸
  // 선알림」). 업로드 진행 中엔 이 사유를 안 보인다(업로드 중엔 실제로 0장이라 두
  // 조건이 동시에 참일 수 있는데, 그땐 「업로드가 끝나면 된다」가 맞는 말 — 페드루
  // PO 明示, 사유 사슬은 한 줄만 뜬다). 저장 버튼은 이 조건과 무관(본문만 먼저 쓰고
  // 이미지는 나중에 붙이는 길을 막지 않는다 — 상신·발행의 조건이지 저장의 조건이
  // 아니다). story #3550 — 판정 소스를 draft.thumbnail_url(단수 대표 1장)에서
  // images.length(캐러셀 N장 목록, 이 화면의 실제 첨부 수)로 옮긴다 — 0장인지가
  // 이제 이 배열의 길이로 정확히 난다.
  const imageRequiredAndMissing = Boolean(imageSpec?.imageRequired) && images.length === 0 && !imageUploadInProgress;

  // story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — video_required와
  // 동형(imageRequiredAndMissing 관례 그대로) — 영상 업로드 진행 中엔 이 사유를
  // 안 보인다(업로드가 끝나면 풀리는 조건이라 그동안은 "업로드가 끝나면 된다"가
  // 맞는 말).
  const videoRequiredAndMissing = videoRequired && !video && !videoUploadInProgress;
  // youtube_metadata_required 채널은 제목이 필수(YouTube API 자체 요구 — 빈 제목
  // 업로드는 provider가 거부한다). 공백만 있는 제목도 미입력과 동형 취급.
  const youtubeTitleMissing = youtubeMetadataEnabled && youtubeTitle.trim().length === 0;
  // story #3815 PR4 그라운딩(2026-09-12, BE 4225 실측) — 발견 즉시 수정: BE
  // `_validate_youtube_metadata`의 tags 합 500자 초과 예외는 라우터 어디서도
  // catch되지 않아(grep 확認) 그대로 통과하면 사용자에게 맨 500(코드 없는 봉투)이
  // 뜬다. 경고만으로 두면 이 사각을 그대로 방치하는 것 — title 필수와 같은 강도로
  // 상신 자체를 막는다(경고 문구는 그대로 두되 이제 진짜 게이트가 된다).
  const youtubeTagsTooLong = youtubeMetadataEnabled
    && youtubeTagsRaw.split(',').map((tag) => tag.trim()).filter(Boolean).join('').length > 500;

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 p-6">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-semibold text-foreground">{t('editTitle')}</h1>
          {/* story f30da19a AC5 — T3(상세 머리). */}
          {isSandboxChannelDraft(draft.channel) ? <SandboxTestBadge /> : null}
        </div>
        <p className="text-sm text-muted-foreground">
          {channelLabel(draft.channel)} · v{draft.current_version}
        </p>
        {/* story 15e481ce(#3453 AC2, 유나 §14-2 안전 표기) — "원문" 단정이 아니라 "같은
            스토리의 글". source_content_item_id 없으면(정상값) 이 줄 자체를 안 그린다.
            #3457 후속(BE #3817 착지분) — source_title이 이제 이 응답에 직접 실려 별도
            왕복이 없다.
            §11-5 staleness 배지(유나 정본 2026-09-04 20:57Z, #3453 AC3 후속 페드루 PO
            確定 2026-09-05로 판정 이관) — 이 줄 옆에만(칩 열이 아니라, "원문 줄 없는데
            배지만"이 구조적으로 안 나오게). source_changed는 서버가 이미 판정한 값만
            본다(true일 때만 렌더 — null/false는 "모른다"·"안 바뀜" 둘 다 무배지).
            문구는 발행 상태로 갈린다(유나 §14-4 — 발행됨에 "바뀌었습니다"만 적으면
            고치려 든다, 기록형 문구로): publication_status==='published'면
            channelPostsSourceChangedBadgePublished(「만들 때 버전 그대로」류 아니라
            그 반대 — 판이 바뀐 기록), 그 외 기존 channelPostsSourceChangedBadge. */}
        {draft.source_content_item_id && draft.source_title ? (
          <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground" data-testid="channel-post-source-link">
            <span>
              {t('channelPostsSourceLabel')}{' '}
              <Link href={flatHref(`/content/${draft.source_content_item_id}`)} className="underline">
                {t('channelPostsSourceLinkText', { title: draft.source_title })}
              </Link>
            </span>
            {draft.source_changed === true ? (
              <span
                className="inline-flex items-center rounded-full border border-border px-1.5 py-0.5 text-xs text-muted-foreground"
                data-testid="channel-post-source-changed-badge"
              >
                {draft.publication_status === 'published'
                  ? t('channelPostsSourceChangedBadgePublished')
                  : t('channelPostsSourceChangedBadge')}
              </span>
            ) : null}
          </p>
        ) : null}
      </div>

      {/* story #3402 ④ — 승인 카드(T5/T6). AC8(UTM 미리보기)·AC9(계정 표시)·AC7(한도
          잔량, 조회 실패도 상태). 게이트 상태는 목록과 같은 파생 함수(deriveChannelPostView,
          위 view)를 그대로 재사용 — 5상태 라벨도 post-status.ts::contentPostStatusLabelKey
          (StatusChip과 동일 출처)를 그대로 쓴다(같은 개념을 두 벌 번역키로 안 나눈다). */}
      <div className="space-y-2 rounded-md border border-border p-4 text-sm" data-testid="channel-post-approval-card">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{t('channelPostsApprovalStatusLabel')}</span>
          <span data-testid="channel-post-gate-status">
            {/* story #3614 갭(PO 確定 2026-09-11) — withdrawn(폐기)은 게이트 파생값보다
                우선한다. 폐기된 초안은 게이트가 없거나(상신 前 폐기) rejected로
                남아(승인 前 반려 뒤 폐기) view.status가 「초안」/「반려」류로 접히는데,
                그건 "아직 안 끝났다"는 뜻이라 종결(withdrawn)과 다른 사실이다 — 재상신
                가능성이 있는 상태와 절대 재상신 불가 상태를 같은 칩으로 보이면 안 된다.
                AC2 — view.status===undefined는 "모른다"(계약 필드 부재 등) — 「—」로
                구별해 「상신 전」(진짜 게이트 없음)과 섞이지 않게 한다. */}
            {draft.draft_status === 'withdrawn'
              ? t('channelPostsWithdrawnStatusLabel')
              : view.status === undefined ? t('originAuthorUnknown') : t(contentPostStatusLabelKey(view.status))}
          </span>
        </div>
        {/* B3(페드루 PO) — 실패 배지는 칩(위 상태 줄) 바로 아래(§17-2 오버레이 규율).
            failureAction===undefined면(정상 대기·완료 등) 아예 안 그린다. story
            f061c1a3 — onRetryClick은 확認 다이얼로그를 여는 것까지만(실제 BFF 호출은
            다이얼로그의 onConfirm=handleRetry). dead_letter·needs_check가 아니면 배지가
            버튼 자체를 안 그려 이 콜백은 안 쓰인다.

            story #3402 갭(페드루 지시, 2026-09-10) — action.kind==='processing'은 아래
            channelPostsAwaitingContainerNotice 알림과 문장이 겹친다(알림이 배지 문구를
            글자 그대로 포함 + 「다음 발」까지 지님). 목록(page.tsx:427)엔 이 알림이 없어
            배지가 유일한 신호라 그대로 두고, 상세는 알림이 대신하므로 이 상태에서만
            배지를 안 그린다.

            story #4015(PO CHANGES 2) — processing_kind==='awaiting_container'면 위 상태
            알림 IIFE가 컨테이너 대기 알림을 «먼저» 세운다(command_status 무관). 서버는
            명령이 blocked/dead_letter로 가면 processing_kind를 null로 되돌리므로(위 컨테이너
            대기 분기 주석) awaiting_container는 pending에서만 온다 — 즉 dead_letter+awaiting_
            container 같은 조합은 «서버상 도달 불가»다. 도달 가능한 상태에선 kind!=='processing'
            억제와 동작이 같고, 이 넓힌 조건은 그 도달 불가 조합에 대한 «방어»다(전수 곱
            테스트가 그 조합까지 돌려도 실패 신호가 1개로 유지되게 한다). */}
        {/* story #4336 AC4 — publishing · publish_stuck은 위 상태 알림(발행 중 · 예산 밖 + 발행 취소)이 이미 말한다 — 배지로 두 번 말하지 않는다. */}
        {failureAction && draft.processing_kind !== 'awaiting_container'
          && failureAction.kind !== 'publishing' && failureAction.kind !== 'publish_stuck' ? (
          <FailureActionBadge
            action={failureAction} displayTimezone={displayTimezone}
            // story #3402 갭 후속(페드루 PO, 2026-09-10 ②) — 이 화면(상세)엔 아래
            // ConfirmDialog가 실제 needs_check 관문(체크리스트·확認버튼 disabled)을
            // 제공한다 — recheckGate=true라 needsRecheck 문면이 「약속을 지키는」 곳.
            recheckGate
            // story #4264 ④ — 승인 필요 멈춤의 뒷문장은 이 화면이 실제로 받은 게이트 상태 · 승인된 예약 시각으로만 고른다.
            approvalContext={(('gate_status' in draft && 'scheduled_at' in draft)
              ? { gateStatus: draft.gate_status ?? null, sealedScheduledAt: draft.scheduled_at ?? null } : undefined)}
            // story #4290 — 버튼은 서버 판정(`command_retryable`)이 참일 때만 — 화면이 상태로 따로 가르지 않는다(가르면 서버 404와 갈라진다).
            onRetryClick={draft.command_retryable
              ? () => { setRetryChecklistConfirmed(false); setRetryConfirmOpen(true); }
              : undefined}
            connectionHref={blockedByConnection(draft.command_status, draft.failure_kind) ? connectRulesHref : undefined}
          />
        ) : null}
        {/* story #3808(Phase3·3-3 PR5b-2, 페드루 PO 確定 2026-09-12) — 스레드 부분
            실패 상태 낱말. thread_segments 배열에서 FE가 직접 계산(BE는 상태
            낱말을 짓지 않는다 — 배열 값만 낸다, §3402 B3 배지와 같은 원칙).
            배열 길이+1(head 제외 이어쓰기 목록의 길이가 아니라, 이미 시도된
            세그먼트 수)로 "N건 중 published개 발행"을, 실패 seq가 있으면
            "k번째 실패"를 덧붙인다. */}
        {draft.thread_segments && draft.thread_segments.length > 0 ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-thread-status">
            {(() => {
              // 페드루 PO 確定(c) — 총 N=channel_payload.thread 길이+1. threadSegments는
              // 이 화면이 최신 버전 로드 시 이미 그 값으로 seed해 둔 상태(위 :911 부근).
              const total = threadSegments.length + 1;
              const publishedCount = draft.thread_segments!.filter((s) => s.status === 'published').length;
              const failed = draft.thread_segments!.find((s) => s.status !== 'published');
              return failed
                ? t('channelPostsThreadStatusPartial', { total, published: publishedCount, failedSeq: failed.sequence })
                : t('channelPostsThreadStatusComplete', { total, published: publishedCount });
            })()}
          </p>
        ) : null}
        <ConfirmDialog
          open={retryConfirmOpen}
          onOpenChange={(next) => { setRetryConfirmOpen(next); if (!next) setRetryChecklistConfirmed(false); }}
          title={t('channelPostsRetryConfirmTitle')}
          description={(
            // 카디르 QA①·유나 §8과 동형 — 「무엇이·되돌릴 수 있나」는 별도 노드(§17-13).
            <>
              <span className="block" data-testid="channel-post-retry-confirm-what">
                {isNeedsCheckGate ? t('channelPostsRetryConfirmWhatNeedsCheck') : t('channelPostsRetryConfirmWhatDeadLetter')}
              </span>
              <span className="block" data-testid="channel-post-retry-confirm-reversible">{t('channelPostsRetryConfirmReversible')}</span>
              {/* AC2 — needs_check(dead_letter 안의 needsRecheck 포함)만 2단계:
                  체크 前엔 확認 버튼 비활성. */}
              {isNeedsCheckGate ? (
                <label className="mt-2 flex items-center gap-2 text-sm text-foreground touch:min-h-ds-touch">
                  <input
                    type="checkbox" checked={retryChecklistConfirmed}
                    onChange={(e) => setRetryChecklistConfirmed(e.target.checked)}
                    data-testid="channel-post-retry-confirm-checklist"
                  />
                  {t('channelPostsRetryConfirmChecklist')}
                </label>
              ) : null}
            </>
          )}
          cancelLabel={tc('cancel')}
          confirmLabel={retrying ? t('channelPostsRetryConfirmPendingCta') : t('channelPostsRetryConfirmAction')}
          confirmDisabled={retrying || (isNeedsCheckGate && !retryChecklistConfirmed)}
          destructive={false}
          onConfirm={() => void handleRetry()}
        />
        <PublicationRetryResultLine result={retryResult} testId="channel-post-retry-result" />
        {/* AC9 — 나가는 계정. */}
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{t('channelPostsApprovalAccountLabel')}</span>
          <span data-testid="channel-post-account-label">{accountLabel ?? t('originAuthorUnknown')}</span>
        </div>
        {/* AC7 — 한도 잔량은 조회값이고 조회 실패도 상태다. 발행 버튼은 이 화면에 없으므로
            (PR2 몫) 여기서는 표시만 — 어떤 상태든 편집·상신을 막지 않는다.
            story #3815 PR4 CHANGES(페드루 PO 決定 2026-09-12 15:17Z) — youtube/
            youtube_sandbox는 이 줄을 숨긴다. 이 「남은 게시」는 연결별 발행 횟수
            축(publishing-limit, BE get_publishing_limit=관대값 자리표)인데
            YouTube엔 그 개념 자체가 없고, 같은 화면의 연결 카드가 이미 「오늘
            사용량」(플랫폼 공유 units 축)을 보여준다 — 같은 사실을 다른 낱말·
            다른 단위로 두 번 말하면 헷갈린다(정본은 사용량 줄 하나). */}
        {draft.channel !== 'youtube' && draft.channel !== 'youtube_sandbox' ? (
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{t('channelPostsApprovalLimitLabel')}</span>
            <span data-testid="channel-post-limit">
              {limit.status === 'loading'
                ? t('originAuthorUnknown')
                : limit.status === 'failed'
                  ? t('channelPostsLimitCheckFailed')
                  : `${limit.quotaTotal - limit.quotaUsage} / ${limit.quotaTotal}`}
            </span>
          </div>
        ) : null}
        {/* AC8 — UTM은 화면이 붙이지 않고 붙은 것을 보인다. link_url이 없으면 그 줄
            자체를 그리지 않는다. */}
        {versions[versions.length - 1]?.tagged_link_preview ? (
          <div className="space-y-1">
            <span className="text-muted-foreground">{t('channelPostsApprovalLinkPreviewLabel')}</span>
            <p className="break-all text-foreground" data-testid="channel-post-tagged-link-preview">
              {versions[versions.length - 1]?.tagged_link_preview}
            </p>
          </div>
        ) : null}
        {/* story #3679(3656 후속) — 링크 미리보기와 달리 이 줄은 항상 그린다(값이
            없어도 「미분류」로 — 훅 축은 "있으면만 보인다"가 아니라 "항상 있는 축인데
            안 태깅된 상태"가 있는 것, insights-board와 같은 사실 표현). */}
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{t('channelPostsApprovalHookLabel')}</span>
          <span data-testid="channel-post-hook-key">
            {versions[versions.length - 1]?.hook_key ?? tDocs('indexCategoryUncategorized')}
          </span>
        </div>
        {/* story #3428(T5-M·§17-14) — 썸네일 + 자동 변환 배지. was_converted=false면
            원본=최종이라 배지 자체를 안 그린다(값은 서버가 낸 것만, 문구 조립만 화면
            몫 — 판정은 안 함). 이미지 없는 초안(thumbnail_url=null)은 이 블록 전체를
            건너뛴다. */}
        {/* story #3556(§17-23⑥, 페드루 PO 確定②·유나 §17-23) — video_url이 실린
            뒤에만 재생 가능한 <video>를 그린다(BE additive 선행, 없으면 undefined —
            지어내지 않는다). 없으면 기존처럼 썸네일만(「재생할 수 없습니다」류를
            지어내지 않는다). */}
        {draft.video_url ? (
          <video
            controls preload="metadata" src={draft.video_url} poster={draft.thumbnail_url ?? undefined}
            className="h-32 w-32 rounded object-cover" data-testid="channel-post-approval-video"
          />
        ) : draft.thumbnail_url ? (
          <div className="space-y-1">
            {/* eslint-disable-next-line @next/next/no-img-element -- story #3428: public-read GCS 오브젝트 URL(외부 도메인, next/image 대상 밖 — avatar_upload.py 소비부와 동형 관례). */}
            <img
              src={draft.thumbnail_url} alt={t('channelPostsImageAttachAlt')} className="h-32 w-32 rounded object-cover"
              data-testid="channel-post-approval-thumbnail"
            />
            {draft.image_was_converted ? (
              <p className="text-xs text-muted-foreground" data-testid="channel-post-image-converted-badge">
                {formatImageConvertedBadge({
                  originalWidth: draft.image_original_width ?? null, finalWidth: draft.image_final_width ?? null,
                  originalBytes: draft.image_original_bytes ?? null, finalBytes: draft.image_final_bytes ?? null,
                }, t)}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* story #3525(PO 確定 2026-09-06 재대조, 유나 §22-12 「댓글은 «마지막 발행»에
          붙는다」) — 이 블록은 원래 view.status==='published' 분기 안에 있었다. #3879가
          draft.publication_id를 «현재 버전의 승인 상태»가 아니라 «마지막 발행
          publication»(버전 무관)으로 재정의했는데도, 이 블록이 여전히 view.status로
          한 번 더 게이팅되고 있어(view.status는 «현재 버전»의 파생값 — 새 버전이
          reapproval_required=true면 'published'가 아니다) 밖에 살아 있는 게시물의
          댓글·인사이트·permalink가 상세에서 사라지는 사고가 재발했다(유나 18회차
          실측, draft 2220797b). 렌더 조건을 draft.publication_id 하나로 좁힌다 —
          #3525 BE(publish 응답에 publication_id 추가)로 동기 발행 즉시반영도 이
          조건 하나로 선다. 「재승인 필요」는 기존 상태 칩(:1193 부근, view.status
          기반, contentStatusReapprovalNeeded)이 이미 독립적으로 그린다 — 칩 문구
          변경 0, 이 블록엔 그 사실을 다시 말하지 않고 아래 안내 한 줄만 얹는다. */}
      {draft.publication_id ? (
        <div className="space-y-2 rounded-md border border-border p-4 text-sm" data-testid="channel-post-published-info">
          {/* story #3525(PO 確定 재대조) — reapproval_required=true(위 칩이 「재승인
              필요」인 바로 그 경우)일 때만, 아래 정보가 "지금 편집 중인 버전"이
              아니라 "마지막으로 나간 버전"의 것임을 블록 머리에 한 번 말한다(인사이트·
              댓글 각각엔 안 넣는다 — 노이즈). 발행됨 상태(재승인 불요)엔 같은 버전
              이야기라 이 줄 자체가 안 뜬다. */}
          {draft.reapproval_required === true ? (
            <p className="text-xs text-muted-foreground" data-testid="channel-post-published-info-last-published-notice">
              {t('channelPostsPublishedInfoLastPublishedNotice')}
            </p>
          ) : null}
          {/* story #3815(Phase3·3-5 PR4, PO 決定②) — 플랫폼 감사 미완으로 실제로
              비공개 게시된 사실을 그대로 배지로. 선례 없음(신규 UI).
              PO 決定(2026-09-12 14:59Z) — 판정은 이 발행물 자체의 역사적 사실
              (draft.publication_privacy_locked, BE 갭이라 지금은 항상 undefined)이
              있으면 그 값을 우선한다 — 없을 때만 연결 레벨 현재 privacy_locked로
              대리(임시, 나중에 감사가 풀려도 "그때 잠겼던" 과거 발행물이 안 잠긴
              것처럼 보이는 사각의 원인 — 디디 소 PR이 필드를 노출하면 대리가 저절로
              걷힌다, `??` 우선순위 그대로 유지). */}
          {youtubeMetadataEnabled && (draft.publication_privacy_locked ?? youtubePrivacyLocked) ? (
            <span
              className="inline-flex w-fit items-center rounded-full border border-border px-1.5 py-0.5 text-xs text-muted-foreground"
              data-testid="channel-post-youtube-published-private-badge"
            >
              {t('channelPostsYoutubePublishedPrivateBadge')}
            </span>
          ) : null}
          {/* story #4264(유나 디자인 확정 · 까디르 codex P1) — 게시는 됐는데 permalink 조회가 실패하면(BE가 id 보존 · permalink만
              비움) 줄을 숨기지 않고 «가져오지 못했어요»를 흐린 글씨로 남긴다(«아직»은 안 붙인다 — 다시 가져오는 길이 없으면 약속). */}
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{t('publishedInfoUrlLabel')}</span>
            {draft.permalink ? (
              <a href={draft.permalink} target="_blank" rel="noreferrer" className="underline">{draft.permalink}</a>
            ) : (
              <span className="text-muted-foreground" data-testid="channel-post-published-url-unavailable">
                {t('publishedInfoUrlUnavailable')}
              </span>
            )}
          </div>
          {draft.published_at ? (
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t('publishedInfoAtLabel')}</span>
              <span>{formatViewerScheduledAt(draft.published_at, displayTimezone).display}</span>
            </div>
          ) : null}
          {draft.external_id ? (
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground" data-testid="channel-post-external-id-label">{t('channelPostsExternalIdLabel')}</span>
              <span data-testid="channel-post-external-id">{draft.external_id}</span>
            </div>
          ) : null}
          {/* story #3499(Phase2·FE) — publication_id 있을 때만(BE #3844 조각4 의존). */}
          <InsightSnapshotBlock
            snapshots={insightSnapshots} orgTimezone={displayTimezone} locale={locale}
            publicationId={draft.publication_id} channel={draft.channel}
          />
          {/* story #3806(Phase3·3-2 PR5, 유나 §절 §1) — 「홍보」 요청 트리거. */}
          {orgId ? (
            <div>
              <Button
                variant="outline" size="sm" onClick={() => setBoostDialogOpen(true)}
                data-testid="channel-post-boost-trigger"
              >
                {t('boostRequestTrigger')}
              </Button>
              <BoostRequestDialog
                open={boostDialogOpen} onOpenChange={setBoostDialogOpen}
                orgId={orgId} publicationId={draft.publication_id}
              />
            </div>
          ) : null}
          {/* story #3517(Phase2·FE, 그라운딩 ① 자리 그대로 — InsightSnapshotBlock 곁,
              같은 draft.publication_id 조건) — 댓글 섹션. 조각①-FE 범위(PO 確定
              2026-09-05): 세 얼굴·수집 시각·목록·지워진 댓글(§22-9)만 — 행 액션
              (작업으로 전환·답변)은 조각②(답변/작업전환 엔드포인트) PR에서. */}
          <CommentsSection
            face={commentsFace}
            displayTimezone={displayTimezone}
            onRefresh={handleCommentsRefresh}
            onConvertToTask={setConvertToTaskComment}
            onReply={handleOpenReply}
            onRetryReply={handleRetryReply}
            onResubmitReply={handleResubmitReply}
          />
        </div>
      ) : null}

      {/* story #3402 PR2(T7/T9) — publication_status는 다섯 상태 밖의 신호라
          deriveChannelPostView가 별도 필드로 얹어 준다(WIP1과 동일 함수, 재사용). T9 —
          부분 성공(container_created)이면 "이어서 발행"이 기본 행동임을 미리 안다
          (발행 버튼 자체의 배선은 이 조각 스코프 밖 — 다음 조각). PR1 rebase
          반영(2026-09-04) — 위 승인 카드가 이미 계산해 둔 `view`를 그대로 재사용한다
          (같은 함수를 두 번 부르지 않는다). */}
      {(() => {
        if (view.unpublished) {
          // story #3426(doc §17-10②) — 회수돼도 승인(gate) 자체는 안 풀린다 — 칩은
          // 「승인됨」 그대로이고 이 오버레이가 "회수됨"을 얹는다(partialSuccess/
          // publicationFailed와 같은 자리). story #3428(PO 확定, 2026-09-04 12:19Z) —
          // unpublished는 published 이후에만 성립하므로 processing_kind(발행 진행 중
          // 신호)와 동시 불가 — 그래도 겹치면 데이터 결함으로 보고 unpublished를
          // 우선한다(이 분기가 processing_kind 분기보다 먼저 온다).
          return (
            <Alert role="status" data-testid="channel-post-unpublished-notice">
              <AlertDescription>
                {/* story #3426 후속(페드루 지시·유나 435fd06d 실측, 2026-09-10) — 이
                    자리가 채널 무관하게 「Threads」를 문자열에 박아 놨었다. 이 화면은
                    sandbox·facebook_sandbox·instagram_sandbox 초안도 서므로(헤더는
                    이미 :1921에서 channelLabel(draft.channel)로 정확히 그린다 —
                    같은 정본 재사용, 새 낱말 0) 그 채널의 라벨로 보간한다. */}
                {t('channelPostsUnpublishedNotice', { channel: channelLabel(draft.channel) })}
              </AlertDescription>
            </Alert>
          );
        }
        // story #3428(§17-15, PO 확定 2026-09-04 12:19Z) — processing_kind='awaiting_
        // container'는 command_status=pending ∧ publication_status=container_created를
        // 서버가 이미 파생한 값(같은 근본 상태를 partialSuccess도 본다) — 명령이 살아
        // 있으면(=아직 자동 재시도/폴링 중) 실패가 아니므로 이 알림 하나만 보이고
        // partialSuccess는 그리지 않는다(아래 분기보다 먼저 체크). 명령이 blocked/
        // dead_letter/needs_check로 전이되면 서버가 processing_kind를 null로 되돌리므로
        // (BE 620beefc _to_draft_list_item) 이 분기는 자연히 사라지고 실패 알림이 대신
        // 선다 — 화면이 두 신호를 조합판정하지 않는다.
        // story #4336(PO 04:57Z) — 워커 틱 예산보다 긴 명령은 집히지 않는다(비종결 · 예산이 커지면 자동으로 집힘). «발행 중»이 아니라 그 사유를 말한다.
        if (cancelPublishResult === 'success' || cancelPublishResult === 'too_late') {
          return (
            <Alert role="status" data-testid="channel-post-cancel-publish-result" data-result={cancelPublishResult}>
              <AlertDescription className="break-keep">
                {cancelPublishResult === 'success' ? t('channelPostsCancelPublishSuccess') : t('channelPostsCancelPublishTooLate')}
              </AlertDescription>
            </Alert>
          );
        }
        if (draft.command_reason_code === WORKER_TICK_BUDGET_TOO_SMALL) {
          return (
            <Alert role="status" variant="warning" data-testid="channel-post-worker-budget-notice">
              <AlertDescription className="space-y-2 break-keep">
                <span className="block">{t('channelPostsPublishStuckNotice')}</span>
                {cancelPublishResult === 'failed' ? (
                  <span className="block" data-testid="channel-post-cancel-publish-failed">{t('channelPostsCancelPublishFailed')}</span>
                ) : null}
                <Button
                  size="sm" variant="outline" disabled={cancellingPublish}
                  onClick={() => void handleCancelPublish()} data-testid="channel-post-cancel-publish-button"
                >
                  {cancellingPublish ? t('channelPostsCancelPublishPendingCta') : t('channelPostsCancelPublishCta')}
                </Button>
              </AlertDescription>
            </Alert>
          );
        }
        if (draft.processing_kind === 'publishing') {
          return (
            <Alert role="status" data-testid="channel-post-publishing-notice">
              <AlertDescription className="break-keep">{t('channelPostsPublishingNotice')}</AlertDescription>
            </Alert>
          );
        }
        if (draft.processing_kind === 'awaiting_container') {
          return (
            <Alert role="status" data-testid="channel-post-awaiting-container-notice">
              <AlertDescription>{t('channelPostsAwaitingContainerNotice')}</AlertDescription>
            </Alert>
          );
        }
        if (view.publicationFailed) {
          // story #4015(§③ 색↔사람 할 일) — 실패 신호는 종류(kind)마다 「사람 할 일」이
          // 달라 FailureActionBadge(위 :2331)가 이미 kind별로 색·액션까지 맞게 낸다.
          // 옛 blanket destructive+「이 시도는 다음 발행에서 이어서 처리돼요」는 auto_retry
          // 조합엔 과경보(자동 복구인데 빨강)·dead_letter/blocked엔 거짓 안내(자동 멈춰
          // 사람이 눌러야 하는데 「자동 이어서」)였고, 같은 화면 배지 「자동 재시도를
          // 멈췄어요」와 정면 모순이었다. 이제 두 규율:
          //   ① failureAction이 서는 조합 = 배지가 유일한 신호(이 알림 안 그린다).
          //   ② 배지가 못 그리는 조합(deriveFailureAction=undefined: command_status가
          //      null·completed·cancelled, 또는 pending/in_progress에 failure_kind 없음)
          //      에서만, 자동을 약속하지 않는 「참인 사실 문장」 하나를 중립(role=status)
          //      으로 낸다. command_status별 문장(§③ doc d6a885cb §5 조합 표):
          //      - cancelled: 실패+취소 사실 유지  - pending: 자동 재시도 예정
          //        (process_due_publication_commands가 pending을 집는다·prod는 승격
          //        스케줄러 등록 뒤 참)  - in_progress: 지금 재발행 중  - null(command
          //        없음)+canPublish: 「다시 발행」 안내(버튼 활성) / 아니면 사실만(버튼
          //        약속 0)  - completed: 도달 불가(all-published라야 completed) → 폴백.
          if (failureAction !== undefined) return null;
          // #4015 CHANGES 2 — 「다시 발행」이라는 없는 버튼을 지어내지 않는다. 안내에
          // 끼우는 이름은 실제 발행 버튼과 «같은 키»(view.isRepublish ? publishRepublishCta
          // : publishCta — 아래 발행 버튼 라벨과 동일)로 보간해 늘 버튼 텍스트와 일치시킨다.
          const republishActionLabel = t(view.isRepublish ? 'publishRepublishCta' : 'publishCta');
          const failedNotice =
            draft.command_status === 'cancelled'
              ? t('channelPostsPublicationFailedCancelledNotice')
              : draft.command_status === 'pending'
                ? t('channelPostsPublicationFailedPendingRetryNotice')
                : draft.command_status === 'in_progress'
                  ? t('channelPostsPublicationFailedInProgressNotice')
                  : !draft.command_status && canPublish
                    ? t('channelPostsPublicationFailedRepublishNotice', { action: republishActionLabel })
                    : t('channelPostsPublicationFailedNotice');
          return (
            <Alert role="status" data-testid="channel-post-publication-failed-notice">
              <AlertDescription>{failedNotice}</AlertDescription>
            </Alert>
          );
        }
        if (view.partialSuccess) {
          // story #3815(페드루 PO CHANGES 2, 2026-09-12 17:58Z/18:01Z 낱말 확定) —
          // reason_reset_at이 미래면 명령형("이어서 발행하세요")이 아니라 사실형
          // 문장으로 — 실패 배지의 「다시 시도」와 이 배너가 같은 게이트
          // (blockedByReasonReset)를 공유하는데, 그 게이트가 걸린 동안 명령형
          // 문구를 유지하면 "재시도는 막혔는데 이어서 발행은 유도"하는 두 세계가
          // 남는다(배포 82 픽셀 2d6b2e4e).
          return (
            <Alert role="status" data-testid="channel-post-partial-success-notice">
              <AlertDescription>
                {blockedByReasonReset
                  ? t('channelPostsPartialSuccessNoticeBlockedByReset')
                  : t('channelPostsPartialSuccessNotice')}
              </AlertDescription>
            </Alert>
          );
        }
        return null;
      })()}

      {/* story #3402 PR2 ②-a/②-b — 발행 버튼. AC5 — 비활성 사유 문구는 버튼 밖에 둔다
          (라벨 안에 넣으면 disabled:opacity-50에 워시된다, Phase 0 실측 그대로 재사용).
          story #3426 — 예약 취소·회수 버튼은 BE #3419(PR#3774) 착지로 복원됨(cancel-
          scheduled·unpublish 엔드포인트 신설·can_unpublish 판정값) — 아래 두 버튼. */}
      <div className="space-y-2">
        <div className="flex gap-2">
          <Button
            onClick={() => void handlePublish()}
            // story #3539 — awaiting_container(IMAGE 컨테이너가 비동기로 이어서 처리
            // 中)는 예약도 backoff도 아닌 세 번째 축(지금 이 순간 실제로 진행 中) —
            // #3808 정정으로 blockedByCommandInFlight가 backoff를 더 이상 안 잠그게
            // 됐지만, 이 축은 그와 무관하게 항상 잠가야 한다(안 그러면 재클릭이
            // CHANNEL_PUBLISH_IN_PROGRESS로 꼬인다).
            disabled={
              !canPublish || publishing || blockedByCommandInFlight
              || draft.processing_kind === 'awaiting_container'
              // story #4336 — 워커가 발행하는 중(publishing)에도 잠근다.
              || draft.processing_kind === 'publishing'
              || draft.command_reason_code === WORKER_TICK_BUDGET_TOO_SMALL
              || (view.partialSuccess && blockedByReasonReset)
              // story #4264(유나 4632 CHANGES) — needs_check(«나갔는지 모름»)면 이 버튼이 확인 없이 다시 보낸다(`POST …/publish` →
              // 기존 command → 어댑터 재호출 · 서버 중복 막이는 «published 발행물 있음»뿐). 배지의 2단계(채널 확인 → «확인했어요 · 다시
              // 시도»)만 문으로 남긴다. not_sent(«안 나감»)는 그대로 열린다.
              || isNeedsCheckGate
            }
            data-testid="channel-post-publish-button"
          >
            {/* story #3402 PR2 ②-c(T9·doc §4-1/§17-4) — 부분 성공(container_created)이면
                기본 행동이 "다시"가 아니라 "이어서 발행"이다(처음부터 하면 컨테이너가
                하나 더 생겨 같은 글이 두 번 나갈 수 있다, §4-1). partialSuccess 분기가
                site-posts의 isRepublish(재승인 뒤 재발행) 분기보다 먼저다 — 둘 다 참일
                일은 없지만(부분성공은 채널 고유 신호, isRepublish는 사이트 공유 파생)
                우선순위를 명시해 둔다. */}
            {publishing
              ? (view.isRepublish ? t('publishRepublishingCta') : t('publishPendingCta'))
              : view.partialSuccess ? t('channelPostsPublishContinueCta')
                : isThreadPartialFailure ? t('channelPostsThreadContinuePublishCta')
                  : view.isRepublish ? t('publishRepublishCta') : t('publishCta')}
          </Button>
          {/* story #3426 ①-b/①-c — 예약 취소·회수 버튼. PR2에서 렌더 보류했던 「발행
              취소」 버튼을 BE #3419 착지로 복원한다. 둘 다 되돌리기 번거로운/불가능한
              전환이라 ConfirmDialog를 거친다(story #2416 — native confirm() 금지). */}
          {showCancelScheduled ? (
            <Button
              variant="outline" disabled={!canCancelScheduled || cancellingScheduled}
              onClick={() => setCancelScheduledConfirmOpen(true)} data-testid="channel-post-cancel-scheduled-button"
            >
              {t('channelPostsCancelScheduledCta')}
            </Button>
          ) : null}
          {showUnpublish && unpublishGate?.blockedReason !== 'unsupported' ? (
            <Button
              variant="outline" disabled={!canUnpublishNow || unpublishing}
              onClick={() => setUnpublishConfirmOpen(true)} data-testid="channel-post-unpublish-button"
            >
              {t('channelPostsUnpublishCta')}
            </Button>
          ) : null}
          {/* story #3614(AC1)+CHANGES(유나 재판정, 페드루 PO 채택) — 「변경 요청 뒤
              재상신」만 있던 작성자의 유일한 다음 행동에 「폐기」를 더한다. BE
              can_withdraw(원저자 또는 org owner/admin ∧ 미발행 ∧ 미폐기) 하나만
              본다 — FE는 org_id/author 비교를 직접 하지 않는다(#3966 프레임
              규칙). */}
          {showWithdraw ? (
            <Button
              variant="outline" disabled={withdrawing}
              onClick={() => setWithdrawConfirmOpen(true)} data-testid="channel-post-withdraw-button"
            >
              {/* story #3608(유나 §22-18 ④-2) 규격 — 진행 중 낱말화, "..." 금지. */}
              {withdrawing ? t('channelPostsWithdrawing') : t('channelPostsWithdrawCta')}
            </Button>
          ) : null}
        </div>
        {canPublish && isNeedsCheckGate ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-publish-locked-needs-check">
            {/* story #4290(유나 05:16Z) — 배지 재시도를 지금 못 누르면(서버 command_retryable=false) 그 버튼을 가리키지 않는다. */}
            {draft.command_retryable
              ? t('channelPostsPublishLockedNeedsCheck', { cta: t('channelPostsFailureCheckedRetryCta') })
              : t('channelPostsPublishLockedNeedsCheckNoRetry')}
          </p>
        ) : null}
        {!canPublish ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-publish-disabled-reason">
            {view.blockedReason === 'SEAL_MISSING'
              ? t('publishDisabledReasonSealMissing')
              : view.status === 'published'
                ? t('publishDisabledReasonAlreadyPublished')
                : t('publishDisabledReason')}
          </p>
        ) : null}
        {/* story #3808(PR5b-2 CHANGES, 페드루 PO 지적 2026-09-12 07:08Z) — 부분 실패로
            버튼이 열린 경우(canPublish=true인데 그 근거가 view.publishable이 아니라
            isThreadPartialFailure)는 위 "이미 발행됐습니다" 문구가 안 뜨는 대신, 무엇이
            벌어질지(몇 번째부터 몇 건) 미리 말해야 한다 — "발행" 누르면 뭐가 나가는지
            모른 채 누르게 두지 않는다(§4-1 partialSuccess의 「이어서 발행」과 같은 원칙). */}
        {isThreadPartialFailure && threadResumeFromSeq !== undefined ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-thread-continue-hint">
            {t('channelPostsThreadContinueHint', { fromSeq: threadResumeFromSeq, remaining: threadRemainingCount })}
          </p>
        ) : null}
        {/* B4(페드루 PO) — canPublish는 참인데 command_status가 pending/blocked라 막힌
            경우는 위와 다른 사유(게이트 문제가 아니라 이미 진행 중이거나 연결이 막힘).
            story #3458 페드루 PO 실물 확認(2026-09-04 17:22Z) — blocked는 canPublish에
            매달면 안 된다: 발행 済 글의 unpublish 명령이 만료 토큰으로 blocked인 조합은
            publishable=false(canPublish=false)라 이 사유줄이 안 뜨는데, 그 상태에선
            FailureActionBadge(짧은 명사구로 줄인 지금)에도 링크가 없어 "연결 화면"이
            화면 어디에도 안 남는다 — 불변식 "blocked 배지가 뜨면 링크 사유줄도 뜬다"를
            지키려면 blocked는 canPublish와 무관하게 독립 렌더해야 한다. pending은 링크
            대상이 없어 그대로 canPublish 안에 둔다. */}
        {draft.command_status === 'blocked' || (canPublish && blockedByCommandInFlight) ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-command-inflight-reason">
            {t.rich(commandInFlightReasonKey, {
              link: (chunks) => <Link href={connectRulesHref} className="underline">{chunks}</Link>,
            })}
          </p>
        ) : null}
        {showCancelScheduled && !canCancelScheduled ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-cancel-scheduled-disabled-reason">
            {t('channelPostsCancelUnpublishOwnerOrAdminOnly')}
          </p>
        ) : null}
        {/* doc §17-11 정본 — unsupported는 대상 아님(문구 없음, 버튼도 없음 — 없는 자리를
            안 그린다). scope_insufficient만 role별 두 문장(owner: 재연결하면 풀림 /
            member: owner에게 요청). role 게이팅(owner/admin 아님)이 blocked_reason보다
            먼저 걸리면 그 사유가 우선(§17-11은 "권한은 있는데 스코프가 없다"는 경우 전용). */}
        {/* 유나 프로브 실측(2026-09-04 17:28Z) — 네 가지 사유가 같은 testid를 덮어써
            프로브가 문구 텍스트로 갈래를 구별해야 했다. data-unpublish-reason 안정
            키를 각 갈래에 하나씩(시각 변화 0) — 프로브·QA가 이 값으로 읽는다. */}
        {showUnpublish && !canUnpublish ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-unpublish-disabled-reason" data-unpublish-reason="role">
            {t('channelPostsCancelUnpublishOwnerOrAdminOnly')}
          </p>
        ) : showUnpublish && canUnpublish && unpublishGate?.blockedReason === 'scope_insufficient' ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-unpublish-disabled-reason" data-unpublish-reason="scope_insufficient">
            {/* owner만 「연결 화면」 링크(재연결이 실제로 갈 곳) — nonOwner 문구는
                owner에게 요청하라는 안내라 이 화면 안에 갈 곳이 없다(링크 없음 그대로). */}
            {role === 'owner'
              ? t.rich('channelPostsUnpublishScopeInsufficientOwner', {
                link: (chunks) => <Link href={connectRulesHref} className="underline">{chunks}</Link>,
              })
              : t('channelPostsUnpublishScopeInsufficientNonOwner')}
          </p>
        ) : showUnpublish && canUnpublish && unpublishGate?.canUnpublish === true && unpublishGate.connectionStatus !== 'active' ? (
          // story #3458 — can_unpublish(어댑터 성질)는 참인데 연결 상태(토큰 등)가
          // active가 아니라 막힌 경우. 「연결 화면」에 인라인 링크(사람이 할 일이 그
          // 하나뿐인데 전역 내비를 뒤지게 하지 않는다).
          <p className="text-xs text-muted-foreground" data-testid="channel-post-unpublish-disabled-reason" data-unpublish-reason="connection_not_active">
            {t.rich('channelPostsUnpublishConnectionNotActive', {
              link: (chunks) => <Link href={connectRulesHref} className="underline">{chunks}</Link>,
            })}
          </p>
        ) : showUnpublish && canUnpublish && unpublishGate === undefined ? (
          // 페드루 PO nit(2026-09-04 09:07Z) — 연결 조회 자체가 실패/아직 안 끝났으면
          // "모른다"인데 버튼만 비활성이고 이유가 없었다(AC1 "사유는 버튼 밖" 규율 위반).
          <p className="text-xs text-muted-foreground" data-testid="channel-post-unpublish-disabled-reason" data-unpublish-reason="unknown">
            {t('channelPostsUnpublishGateUnknown')}
          </p>
        ) : null}
        {publishResult ? (
          <Alert variant={publishResult.type === 'error' ? 'destructive' : 'default'} role={publishResult.type === 'error' ? 'alert' : 'status'} data-testid="channel-post-publish-result">
            <AlertDescription>
              {publishResult.type === 'success'
                ? t('publishSuccess', { time: draft.published_at ? formatViewerScheduledAt(draft.published_at, displayTimezone).display : '' })
                : publishResult.type === 'scheduled'
                  ? t('channelPostsPublishScheduled', { time: publishResult.scheduledAt ? formatScheduledAt(publishResult.scheduledAt, teamTz, displayTimezone).display : t('originAuthorUnknown') })
                  : (
                    // story #3402 AC11(doc §5-1) — "왜 막혔나"(text)와 "밖으로 나갔나"
                    // (externalImpact)는 서로 다른 사실이라 별도 텍스트 노드로 따로 둔다
                    // (카디르 QA 계획 ④ — 겹치는 단어로 한 문장에 뭉쳐 정규식 하나로 통과
                    // 하는 함정 방지, 개별 assert 가능하게). 카디르 QA 실결함 지적
                    // (2026-09-04) — 이 블록의 부모가 AlertDescription(=<p>)이라 여기서
                    // <p>를 또 쓰면 p 안에 p가 중첩돼 HTML 무효+Next hydration 에러가
                    // 실제로 났다(jsdom 테스트는 관대해서 안 잡음). <span className="block">
                    // 로 교체 — 줄바꿈은 유지하되 유효한 중첩.
                    <>
                      <span className="block" data-testid="channel-post-publish-error-reason">{publishResult.text}</span>
                      {publishResult.externalImpact ? (
                        <span className="block" data-testid="channel-post-publish-external-impact">
                          {publishResult.externalImpact === 'reached_provider'
                            ? t('channelPostsExternalImpactReachedProvider')
                            : publishResult.externalImpact === 'unknown'
                              ? t('channelPostsExternalImpactUnknown')
                              : t('channelPostsExternalImpactNotSent')}
                        </span>
                      ) : null}
                    </>
                  )}
            </AlertDescription>
            {publishResult.type === 'error' ? <RawDetailsToggle raw={publishResult.raw} label={t('errorRawDetailsToggle')} /> : null}
          </Alert>
        ) : null}

        <ConfirmDialog
          open={cancelScheduledConfirmOpen}
          onOpenChange={setCancelScheduledConfirmOpen}
          title={t('channelPostsCancelScheduledConfirmTitle')}
          description={(
            // 카디르 QA①·유나 §8 — 「무엇이 멈추나」·「되돌릴 수 있나」는 서로 다른 사실이라
            // 한 노드에 뭉치지 않는다(AC11 두 문장과 같은 규율). DialogDescription이 <p>라
            // 안쪽도 <span className="block">로 — p 중첩 금지(story #3402 QA 실결함과 동형).
            <>
              <span className="block" data-testid="channel-post-cancel-scheduled-confirm-what">{t('channelPostsCancelScheduledConfirmWhat')}</span>
              <span className="block" data-testid="channel-post-cancel-scheduled-confirm-reversible">{t('channelPostsCancelScheduledConfirmReversible')}</span>
            </>
          )}
          cancelLabel={t('channelPostsCancelScheduledConfirmCancel')}
          confirmLabel={t('channelPostsCancelScheduledConfirmAction')}
          onConfirm={() => void handleCancelScheduled()}
        />
        {cancelScheduledResult ? (
          <Alert
            variant={cancelScheduledResult.type === 'error' ? 'destructive' : 'default'}
            role={cancelScheduledResult.type === 'error' ? 'alert' : 'status'}
            data-testid="channel-post-cancel-scheduled-result"
          >
            <AlertDescription>
              {cancelScheduledResult.type === 'success' ? t('channelPostsCancelScheduledSuccess') : cancelScheduledResult.text}
            </AlertDescription>
            {cancelScheduledResult.type === 'error' ? <RawDetailsToggle raw={cancelScheduledResult.raw} label={t('errorRawDetailsToggle')} /> : null}
          </Alert>
        ) : null}
        {/* 페드루 PO 블로커(2026-09-04 09:02Z) — 성공 배너만으로는 §17-10 "취소됨"
            상태가 상세에 안 남는다. 회수됨 Alert와 같은 자리에 오버레이로 얹는다. */}
        {draft.command_status === 'cancelled' ? (
          <Alert role="status" data-testid="channel-post-cancelled-notice">
            <AlertDescription>{t('channelPostsCancelledNotice')}</AlertDescription>
          </Alert>
        ) : null}

        <ConfirmDialog
          open={unpublishConfirmOpen}
          onOpenChange={setUnpublishConfirmOpen}
          title={t('channelPostsUnpublishConfirmTitle')}
          description={(
            <>
              <span className="block" data-testid="channel-post-unpublish-confirm-what">
                {t('channelPostsUnpublishConfirmWhat', { channel: channelLabel(draft.channel) })}
              </span>
              <span className="block" data-testid="channel-post-unpublish-confirm-reversible">{t('channelPostsUnpublishConfirmReversible')}</span>
            </>
          )}
          cancelLabel={tc('cancel')}
          confirmLabel={t('channelPostsUnpublishConfirmAction')}
          onConfirm={() => void handleUnpublish()}
        />
        {unpublishResult ? (
          <Alert
            variant={unpublishResult.type === 'error' ? 'destructive' : 'default'}
            role={unpublishResult.type === 'error' ? 'alert' : 'status'}
            data-testid="channel-post-unpublish-result"
          >
            <AlertDescription>
              {unpublishResult.type === 'success' ? t('channelPostsUnpublishSuccess') : unpublishResult.text}
            </AlertDescription>
            {unpublishResult.type === 'error' ? <RawDetailsToggle raw={unpublishResult.raw} label={t('errorRawDetailsToggle')} /> : null}
          </Alert>
        ) : null}

        <ConfirmDialog
          open={withdrawConfirmOpen}
          onOpenChange={setWithdrawConfirmOpen}
          title={t('channelPostsWithdrawConfirmTitle')}
          description={(
            <>
              <span className="block" data-testid="channel-post-withdraw-confirm-what">{t('channelPostsWithdrawConfirmWhat')}</span>
              <span className="block" data-testid="channel-post-withdraw-confirm-reversible">{t('channelPostsWithdrawConfirmReversible')}</span>
            </>
          )}
          cancelLabel={tc('cancel')}
          confirmLabel={t('channelPostsWithdrawConfirmAction')}
          onConfirm={() => void handleWithdraw()}
        />
        {withdrawResult ? (
          <Alert
            variant={withdrawResult.type === 'error' ? 'destructive' : 'default'}
            role={withdrawResult.type === 'error' ? 'alert' : 'status'}
            data-testid="channel-post-withdraw-result"
          >
            <AlertDescription>
              {withdrawResult.type === 'success' ? t('channelPostsWithdrawSuccess') : withdrawResult.text}
            </AlertDescription>
            {withdrawResult.type === 'error' ? <RawDetailsToggle raw={withdrawResult.raw} label={t('errorRawDetailsToggle')} /> : null}
          </Alert>
        ) : null}
      </div>

      <div className="space-y-2">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          className="w-full rounded-md border border-border p-3 text-base lg:text-sm"
          data-testid="channel-post-text-field"
        />
        {/* AC6 — 500은 화면에 박지 않는다: maxTextLength가 실제 어댑터 선언값. */}
        <div className="flex items-center justify-between text-xs">
          <span
            className={isOverLimit ? 'rounded-full bg-destructive-tint px-1.5 py-0.5 text-foreground' : 'text-muted-foreground'}
            data-testid="channel-post-char-count"
          >
            {typeof maxTextLength === 'number'
              ? `${textLength} / ${maxTextLength}`
              : maxTextLength === null
                ? `${textLength} · ${t('channelPostsCharLimitUnknown')}`
                : `${textLength}`}
          </span>
        </div>
        {/* story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — 챕터 도움
            문구(youtube_metadata_required 채널 전용, 신규 필드 0 — 기존 text가
            그대로 YouTube의 "설명"란으로 나간다). Ghost의 PASTED_SECRET_PLAN_
            NOTE_KEY와 동형 원칙 — 이 축이 없는 채널은 그냥 안 그린다. */}
        {youtubeMetadataEnabled ? (
          <p className="text-xs text-muted-foreground" data-testid="channel-post-youtube-chapters-hint">
            {t('channelPostsYoutubeChaptersHint')}
          </p>
        ) : null}
        {/* story #3472 2부(유나 §16-7) — "그 필드 아래" 그 필드 것만 목록. 경고색
            없음(아직 아무것도 실패하지 않았다·사람이 고치는 중). FailureActionBadge
            동형 아님(하우스 폼 검증 관례=필드 아래 한 줄, channel-post-text-field-
            empty-reason과 같은 톤). story #3483 — 공용 컴포넌트로(site-posts 재사용). */}
        <ContentRuleViolationList
          violations={violations.filter((v) => v.field === 'text')}
          testId="channel-post-rule-violation-text"
          t={t}
        />
        <input
          value={linkUrl}
          onChange={(e) => setLinkUrl(e.target.value)}
          placeholder="https://…"
          className="w-full rounded-md border border-border p-2 text-base lg:text-sm"
          data-testid="channel-post-link-field"
        />
        <ContentRuleViolationList
          violations={violations.filter((v) => v.field === 'link_url')}
          testId="channel-post-rule-violation-link"
          t={t}
        />
      </div>

      {/* story #3808(Phase3·3-3 PR5b-2, 페드루 PO 確定 2026-09-12) — 스레드
          이어쓰기 목록. thread_max_segments<=0(어댑터 미선언)이면 이 채널은
          스레드 미지원 — 목록 UI 자체를 안 그린다(채널 이름 하드코딩 금지 축,
          image_max_count와 동형 관례). */}
      {threadMaxSegments > 0 ? (
        <Card className="space-y-2 p-3 text-sm" data-testid="channel-post-thread-editor">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{t('channelPostsThreadEditorLabel')}</span>
            <span className="text-xs text-muted-foreground" data-testid="channel-post-thread-count">
              {/* 발견 즉시 수정(2026-09-12) — thread_max_segments는 헤드 제외 이어쓰기
                  배열 자체의 상한(위 isThreadOverCap과 같은 근거)이라, 여기도 같은
                  단위(이어쓰기 개수)로 비교해야 한다. 헤드를 더한 값과 비교하면
                  실제로 상한에 못 미쳤는데 "도달"로 보이는 off-by-one이 난다. */}
              {t('channelPostsThreadSegmentCount', { count: threadSegments.length, max: threadMaxSegments })}
            </span>
          </div>
          {threadSegments.map((seg, i) => {
            const segLength = channelTextLength(seg);
            const segOverLimit = typeof maxTextLength === 'number' && segLength > maxTextLength;
            return (
              // story #3785(유나 定, 페드루 PO 지시 2026-09-12 07:43Z) — verify-no-card-
              // surfaceless-box 가드가 요구하는 표면 프리미티브 그대로: 세그먼트 입력칸
              // 자체를 Card(surface='subtle', 바깥 Card와 구별되는 중첩 표면)로 감싸고
              // textarea는 표면 위 투명 입력으로(테두리 없는 상자를 만들지 않는다).
              <Card key={i} surface="subtle" className="space-y-1 p-2" data-testid={`channel-post-thread-segment-${i}`}>
                <div className="flex items-start gap-2">
                  <span className="mt-2 shrink-0 text-xs text-muted-foreground">{i + 2}.</span>
                  <textarea
                    value={seg}
                    onChange={(e) => {
                      const next = [...threadSegments];
                      next[i] = e.target.value;
                      setThreadSegments(next);
                    }}
                    rows={3}
                    className="w-full bg-transparent text-base lg:text-sm"
                    data-testid={`channel-post-thread-segment-field-${i}`}
                  />
                  <Button
                    variant="ghost"
                    onClick={() => setThreadSegments(threadSegments.filter((_, j) => j !== i))}
                    data-testid={`channel-post-thread-segment-remove-${i}`}
                    // story #3592(유나 §22-18, verify-no-new-repeated-row-action-names 가드) —
                    // 행마다 반복되는 정적 라벨("삭제") 버튼은 접근성 이름에 순번을 품어야
                    // 한다(channelPostsImageRemoveActionLabel과 동형 관례).
                    aria-label={t('channelPostsThreadSegmentRemoveActionLabel', { position: i + 2 })}
                  >
                    {t('channelPostsThreadSegmentRemove')}
                  </Button>
                </div>
                <span
                  className={segOverLimit ? 'rounded-full bg-destructive-tint px-1.5 py-0.5 text-foreground text-xs' : 'text-xs text-muted-foreground'}
                  data-testid={`channel-post-thread-segment-char-count-${i}`}
                >
                  {typeof maxTextLength === 'number' ? `${segLength} / ${maxTextLength}` : `${segLength}`}
                </span>
              </Card>
            );
          })}
          {isThreadOverCap ? (
            <p className="text-xs text-destructive" data-testid="channel-post-thread-over-cap">
              {t('channelPostsThreadOverCap', { max: threadMaxSegments })}
            </p>
          ) : null}
          <Button
            variant="outline"
            onClick={() => setThreadSegments([...threadSegments, ''])}
            disabled={threadSegments.length >= threadMaxSegments}
            data-testid="channel-post-thread-segment-add"
          >
            {t('channelPostsThreadSegmentAdd')}
          </Button>
        </Card>
      ) : null}

      {/* story #3815(Phase3·3-5 PR4, 페드루 PO 確定 2026-09-12) — YouTube 구조화
          메타데이터(제목·태그·카테고리·공개범위). youtube_metadata_required<=0/false
          (어댑터 미선언)이면 이 카드 자체를 안 그린다(thread_max_segments·
          image_required와 동형 관례 — 채널 이름 하드코딩 금지). */}
      {youtubeMetadataEnabled ? (
        <Card className="space-y-3 p-3 text-sm" data-testid="channel-post-youtube-metadata-editor">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="channel-post-youtube-title">
              {t('channelPostsYoutubeTitleLabel')}
            </label>
            <Input
              id="channel-post-youtube-title"
              value={youtubeTitle}
              onChange={(e) => setYoutubeTitle(e.target.value.slice(0, 100))}
              maxLength={100}
              data-testid="channel-post-youtube-title-field"
            />
            <span className="text-xs text-muted-foreground" data-testid="channel-post-youtube-title-char-count">
              {`${youtubeTitle.length} / 100`}
            </span>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="channel-post-youtube-tags">
              {t('channelPostsYoutubeTagsLabel')}
            </label>
            <Input
              id="channel-post-youtube-tags"
              value={youtubeTagsRaw}
              onChange={(e) => setYoutubeTagsRaw(e.target.value)}
              placeholder={t('channelPostsYoutubeTagsPlaceholder')}
              // story #3815 PR4 CHANGES 4(페드루 PO 決定 2026-09-12 15:29Z) —
              // 카운터·차단·필드가 한 세계여야 한다(카운터만 빨강이고 테두리는
              // 포커스 초록이면 어긋난 신호). aria-invalid는 <Input> 프리미티브가
              // 이미 aria-invalid:border-destructive 변형을 내장하고 있어(디자인
              // 시스템 계약 그대로 재사용, 새 스타일 발명 0) 이 값만 얹으면 된다.
              aria-invalid={youtubeTagsTooLong}
              data-testid="channel-post-youtube-tags-field"
            />
            {/* story #3815 — 합 500자(쉼표·공백 제외 각 태그 길이 합, BE
                `_validate_youtube_metadata` 실측 상한). 그라운딩 재확認(2026-09-12,
                4225 실 소스) — 이 위반은 라우터 어디서도 catch되지 않아 넘기면
                맨 500이 뜬다(§youtubeTagsTooLong). 그래서 카운터만이 아니라
                상신 자체를 막는 실제 게이트다. */}
            <span
              className={youtubeTagsTooLong ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}
              data-testid="channel-post-youtube-tags-char-count"
            >
              {`${youtubeTagsRaw.split(',').map((tag) => tag.trim()).filter(Boolean).join('').length} / 500`}
            </span>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="channel-post-youtube-category">
              {t('channelPostsYoutubeCategoryLabel')}
            </label>
            <select
              id="channel-post-youtube-category"
              value={youtubeCategoryId}
              onChange={(e) => setYoutubeCategoryId(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-base lg:text-sm"
              data-testid="channel-post-youtube-category-field"
            >
              <option value="">{t('channelPostsYoutubeCategoryNone')}</option>
              {YOUTUBE_CATEGORY_IDS.map((c) => (
                <option key={c.id} value={c.id}>{t(c.labelKey)}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="channel-post-youtube-privacy">
              {t('channelPostsYoutubePrivacyLabel')}
            </label>
            <select
              id="channel-post-youtube-privacy"
              value={youtubePrivacyLocked ? 'private' : youtubePrivacyStatus}
              onChange={(e) => setYoutubePrivacyStatus(e.target.value as 'public' | 'unlisted' | 'private')}
              disabled={youtubePrivacyLocked}
              className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-base lg:text-sm"
              data-testid="channel-post-youtube-privacy-field"
            >
              <option value="public">{t('channelPostsYoutubePrivacyPublic')}</option>
              <option value="unlisted">{t('channelPostsYoutubePrivacyUnlisted')}</option>
              <option value="private">{t('channelPostsYoutubePrivacyPrivate')}</option>
            </select>
            {/* story #3815(PO 決定②) — 플랫폼 감사 미완 사실 고지(연결·고객 무관
                앱 전체 축 — "확인 못했다"류 0, 실제로 잠겨 있다는 사실 그대로). */}
            {youtubePrivacyLocked ? (
              <p className="text-xs text-muted-foreground" data-testid="channel-post-youtube-privacy-locked-note">
                {t('channelPostsYoutubePrivacyLockedNote')}
              </p>
            ) : null}
          </div>
        </Card>
      ) : null}

      {/* story #3556(§17-23①, 유나 確定 2026-09-06) — video_max_bytes>0일 때만
          슬롯을 그린다(어댑터가 영상을 선언하지 않으면 슬롯 자체가 없다). 자리는
          이미지(커버) 구역 «위»(커버는 영상에 딸린 것이므로 영상이 먼저 온다).
          동작은 하나뿐 — 영상 없으면 「영상 선택」, 있으면 「영상 바꾸기」(삭제 버튼
          없음 — BE에 DELETE가 없다, 確定①). */}
      {videoSpec && videoSpec.maxBytes > 0 ? (
        <div className="space-y-2 rounded-md border border-border p-3 text-sm" data-testid="channel-post-video-attach">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{t('channelPostsVideoAttachLabel')}</span>
          </div>
          <p className="text-xs text-muted-foreground" data-testid="channel-post-video-spec-tag">
            {/* story #3815 PR4 CHANGES(페드루 PO 決定 2026-09-12 15:17Z·15:29Z) —
                비율 제약이 없으면(aspectTarget<=0, YouTube 등) 그 구간을 아예
                생략한다(«없는 것을 수로 그리는» 것 방지 — 예전엔 1/0=Infinity가
                그대로 "1:Infinity"로 떴다). 용량은 GB대에서 끝수 0을 뗀다
                (formatVideoMaxBytesSpec). 길이 하한이 실 제약 아니면(≤1초)
                사람 단위 「최대 …」로, 실 제약이면 원시 초 범위 그대로(회귀 0,
                formatVideoDurationSpec). */}
            {[
              t('channelPostsVideoSpecTagSize', { maxBytes: formatVideoMaxBytesSpec(videoSpec.maxBytes) }),
              formatVideoDurationSpec(videoSpec.minSeconds, videoSpec.maxSeconds, t),
              videoSpec.aspectTarget > 0 ? formatVideoAspectRatio(videoSpec.aspectTarget) : null,
              formatVideoCodecs(videoSpec.codecs),
            ].filter(Boolean).join(' · ')}
          </p>
          {video ? (
            <div className="space-y-1">
              <video
                controls preload="metadata" src={video.videoUrl} poster={draft?.thumbnail_url ?? undefined}
                className="h-32 w-32 rounded object-cover" data-testid="channel-post-video-preview"
              />
              {/* story #3556(§17-23⑤-1, 유나 確定 2026-09-06 06:03Z) — 업로드 직후
                  메타 한 줄(라벨 없음). 확定 뒤에만 뜬다(업로드 中엔 아래 단계 문구가
                  이 자리를 진다) — 네 조각 다 없으면(§17-23④) 줄 자체를 안 그린다. */}
              {formatVideoMetaLine(video, t) ? (
                <p className="text-xs text-muted-foreground" data-testid="channel-post-video-meta">
                  {formatVideoMetaLine(video, t)}
                </p>
              ) : null}
            </div>
          ) : null}
          <input
            ref={videoFileInputRef}
            type="file"
            accept="video/*"
            hidden
            data-testid="channel-post-video-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleVideoFileSelected(file);
            }}
          />
          <Button
            type="button" variant="outline" size="sm"
            disabled={videoUploadInProgress || videoTriggerBlockedByImages}
            onClick={() => videoFileInputRef.current?.click()}
            data-testid="channel-post-video-attach-trigger"
          >
            {video ? t('channelPostsVideoReplaceTriggerCta') : t('channelPostsVideoAttachTriggerCta')}
          </Button>
          {/* story #3575(PO 確定 ①, 유나 §17-23④ 낱말 확定 2026-09-06) — 비활성 버튼
              «밖»의 사유 한 줄(툴팁 아님). 업로드 진행 中엔 아래 진행 문구가 이미
              이유를 말하므로 이 사유는 안 겹쳐 뜬다(videoUploadInProgress와 배타). */}
          {!videoUploadInProgress && videoTriggerBlockedByImages ? (
            <p className="text-xs text-muted-foreground" data-testid="channel-post-video-blocked-by-images-reason">
              {t('channelPostsVideoBlockedByImagesReason')}
            </p>
          ) : null}
          {videoUploadInProgress ? (
            <p className="break-keep text-xs text-muted-foreground" data-testid="channel-post-video-upload-progress">
              {videoUploadStatus.phase === 'requesting_url'
                ? t('channelPostsImageUploadRequestingUrl')
                : videoUploadStatus.phase === 'uploading'
                  ? t('channelPostsVideoUploading', { pct: videoUploadStatus.progress })
                  : videoUploadStatus.phase === 'confirming' && videoUploadStatus.slow
                    ? `${t('channelPostsImageConfirming')} ${tc('backgroundJobSlow')}`
                    : t('channelPostsImageConfirming')}
            </p>
          ) : null}
          {videoUploadStatus.phase === 'error' ? (
            <Alert variant="destructive" role="alert" data-testid="channel-post-video-upload-error">
              <AlertDescription className="break-keep">{videoUploadStatus.text}</AlertDescription>
              <RawDetailsToggle raw={videoUploadStatus.raw} label={t('errorRawDetailsToggle')} />
            </Alert>
          ) : null}
        </div>
      ) : null}

      {/* story #3428(T3-M·§17-16) — image_max_count<=0(미지원 채널, 또는 아직 모른다)
          이면 첨부 칸 자체를 그리지 않는다. 규격 태그는 어댑터 선언값 그대로(하드코딩
          금지 축) — 값을 지어내지 않는다. */}
      {imageSpec && imageSpec.maxCount > 0 ? (
        <div className="space-y-2 rounded-md border border-border p-3 text-sm" data-testid="channel-post-image-attach">
          <div className="flex items-center justify-between">
            {/* story #3550(BE 2/2 #3910 계약 확定, 2026-09-06) — B3(2026-09-04)가
                "다중첨부 아니다"라 개수를 안 적던 것과 반대로, 이제 파일 선택마다
                실제로 이미지가 하나씩 늘어난다(캐러셀). 개수는 ImageAttachmentList의
                count 태그가 맡는다(여기서 다시 안 적어 겹치는 문장 0).
                story #3556(§17-23④, 유나 確定) — 영상이 있으면 이 구역은 「이미지」가
                아니라 그 영상의 «커버»다(하는 일이 달라졌으므로 이름이 달라야 한다) —
                라벨·트리거 낱말만 바뀌고 컴포넌트·업로드 경로·검증은 그대로. */}
            <span className="text-muted-foreground">
              {video ? t('channelPostsCoverAttachLabel') : t('channelPostsImageAttachLabel')}
            </span>
          </div>
          <p className="text-xs text-muted-foreground" data-testid="channel-post-image-spec-tag">
            {/* story #3591(유나 §17-23④ 짝, PO 確定 2026-09-06) — 영상이 있으면
                이 구역은 커버(BE가 video_aspect_target으로 잰다, 3578) — 비율
                조각만 videoSpec 이름표(formatVideoAspectRatio, 3586 거부 문장과
                같은 헬퍼)로 바꾸고 나머지 조각(형식·용량·너비·색상공간)은 이미지
                규격 그대로. 영상 없으면 아래 캐러셀 분기 무변. */}
            {video && videoSpec
              ? t('channelPostsCoverSpecTag', {
                  formats: imageSpec.formats.map((f) => f.replace('image/', '').toUpperCase()).join(', '),
                  maxBytes: formatFileSize(imageSpec.maxBytes),
                  aspectTarget: formatVideoAspectRatio(videoSpec.aspectTarget),
                  widthMin: imageSpec.widthMin,
                  widthMax: imageSpec.widthMax,
                  colorSpace: imageSpec.colorSpace,
                })
              : /* story #3530(유나 §17-16④, PO 確定 2026-09-06) — aspectMin>0(선언
                있음)일 때만 두 경계를 보인다. 0(미선언)이면 지금처럼 최대만 —
                0을 1:∞로 뒤집지 않는다. */
              imageSpec.aspectMin > 0
              ? t('channelPostsImageSpecTagWithMin', {
                  formats: imageSpec.formats.map((f) => f.replace('image/', '').toUpperCase()).join(', '),
                  maxBytes: formatFileSize(imageSpec.maxBytes),
                  aspectMinDisplay: formatAspectBound(imageSpec.aspectMin),
                  aspectMaxDisplay: formatAspectBound(imageSpec.aspectMax),
                  widthMin: imageSpec.widthMin,
                  widthMax: imageSpec.widthMax,
                  colorSpace: imageSpec.colorSpace,
                })
              : t('channelPostsImageSpecTag', {
                  formats: imageSpec.formats.map((f) => f.replace('image/', '').toUpperCase()).join(', '),
                  maxBytes: formatFileSize(imageSpec.maxBytes),
                  aspectMax: imageSpec.aspectMax,
                  widthMin: imageSpec.widthMin,
                  widthMax: imageSpec.widthMax,
                  // N(페드루 PO, 2026-09-04 13:27Z) — 연결 응답에서 이미 읽던 image_color_space가
                  // imageSpec까지만 오고 화면엔 한 번도 안 실렸던 갭.
                  colorSpace: imageSpec.colorSpace,
                })}
          </p>
          {/* story #3550(BE 2/2 #3910 계약 확定) — 단일 <img> 슬롯을 N장 목록으로
              교체(디디 설계 메모 §13-3 재확인 — 단일 슬롯 옛 §13-8 인용은 #3549
              오귀속 정정, "있는 그대로 그린다"는 장별 변환 배지로 이 컴포넌트
              안에서 적용). 유나 §17 회차(장별 배지·위/아래 이동 낱말)는 이 PR
              프리뷰가 아니라 dev 배포 뒤 실픽셀로 연다 — 여기 낱말은 골격 그대로.
              디디 재확認: draft.thumbnail_url·image_was_converted 등 단수 필드는
              무변경(별개 대표 1장 계약, 승인 카드가 그대로 쓴다) — 이 화면만
              images(N장 목록)로 옮긴다. */}
          <ImageAttachmentList
            images={images.map((img) => ({
              url: img.image_url ?? '', wasConverted: img.was_converted,
              originalWidth: img.original_width, finalWidth: img.final_width,
              originalBytes: img.original_bytes, finalBytes: img.final_bytes,
            }))}
            maxCount={effectiveImageMaxCount}
            disabled={imageUploadInProgress || imagesActionInProgress}
            onReorder={(from, to) => void handleReorderImage(from, to)}
            onDelete={(index) => void handleDeleteImage(index)}
          />
          {imagesActionError ? (
            <Alert variant="destructive" role="alert" data-testid="channel-post-images-action-error">
              <AlertDescription>{imagesActionError.text}</AlertDescription>
              <RawDetailsToggle raw={imagesActionError.raw} label={t('errorRawDetailsToggle')} />
            </Alert>
          ) : null}
          {/* ②(유나 지적, 2026-09-04) — <input type=file>는 접근 가능한 이름이 0이고
              그리는 브라우저 기본 컨트롤 라벨("파일 선택" 등)이 브라우저 로케일을 따라
              앱 로케일과 어긋난다. 실제로 화면에 그리는 것은 라벨이 붙은 Button — input
              자체는 hidden으로 접근성 트리 밖에 두고 ref로만 클릭을 위임한다. */}
          <input
            ref={imageFileInputRef}
            type="file"
            accept={imageSpec.formats.join(',')}
            hidden
            data-testid="channel-post-image-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleImageFileSelected(file);
            }}
          />
          <Button
            type="button" variant="outline" size="sm"
            // story #3575(유나 §17-23④ 정정 2026-09-06, 페드루 PO 전언) — 「가득 참
            // 비활성」 금지: 영상이 있을 때 커버 구역은 상한 1이어도 트리거를 닫지
            // 않는다(BE가 새 업로드를 «교체»로 처리하니 닫으면 "할 수 없다"는 거짓
            // 신호 — §5-2 위반). 가득 참 비활성은 영상 없는 순수 이미지 캐러셀
            // (3564)에서만 유효.
            disabled={imageUploadInProgress || (!video && images.length >= effectiveImageMaxCount)}
            onClick={() => imageFileInputRef.current?.click()}
            data-testid="channel-post-image-attach-trigger"
          >
            {video
              ? (images.length > 0 ? t('channelPostsCoverReplaceTriggerCta') : t('channelPostsCoverAttachTriggerCta'))
              : t('channelPostsImageAttachTriggerCta')}
          </Button>
          {imageUploadInProgress ? (
            <p className="text-xs text-muted-foreground" data-testid="channel-post-image-upload-progress">
              {imageUploadStatus.phase === 'requesting_url'
                ? t('channelPostsImageUploadRequestingUrl')
                : imageUploadStatus.phase === 'uploading'
                  ? t('channelPostsImageUploading')
                  : t('channelPostsImageConfirming')}
            </p>
          ) : null}
          {/* story #3564(유나 24회차 결함②·§5-2, 페드루 PO 確定 2026-09-06) — 캐러셀이
              가득 차도(images.length>=maxCount) 트리거가 활성 상태였다(§5-2 "그려진
              컨트롤은 할 수 있다는 단정" 위반 — 눌러도 서버 422로만 막힘). 업로드
              진행 中엔 이 사유를 안 보인다(위 진행 문구가 이미 이유를 말한다). */}
          {/* story #3575(유나 §17-23④ 정정 — 「가득 참 비활성」 금지) — 영상이 있으면
              가득 참 사유 자체를 안 그린다(트리거가 안 닫혀 있으니 "가득 찼다"는
              말도 거짓 — 실제로는 다음 선택이 교체로 된다). 영상 없는 순수 이미지
              캐러셀(3564)에서만 이 사유가 유효. */}
          {!video && !imageUploadInProgress && images.length >= effectiveImageMaxCount ? (
            <p className="text-xs text-muted-foreground" data-testid="channel-post-image-max-count-reached-reason">
              {t('channelPostsImageMaxCountReachedReason', { max: effectiveImageMaxCount })}
            </p>
          ) : null}
          {imageUploadStatus.phase === 'error' ? (
            <Alert variant="destructive" role="alert" data-testid="channel-post-image-upload-error">
              <AlertDescription className="break-keep">{imageUploadStatus.text}</AlertDescription>
              <RawDetailsToggle raw={imageUploadStatus.raw} label={t('errorRawDetailsToggle')} />
            </Alert>
          ) : null}
        </div>
      ) : null}

      {saveMessage ? (
        <Alert variant={saveMessage.type === 'error' ? 'destructive' : 'default'} role="status">
          <AlertDescription>{saveMessage.text}</AlertDescription>
          {saveMessage.type === 'error' ? <RawDetailsToggle raw={saveMessage.raw} label={t('errorRawDetailsToggle')} /> : null}
        </Alert>
      ) : null}

      {/* doc a0da40c9 §19-7(디자인 유나 確定 2026-09-05) — 상신 버튼 «위» 자체 줄(옆
          아님 — 선택 입력을 버튼 옆에 두면 필수처럼 보이고, 버튼 라벨이 좁은 화면에서
          깨진다). 별도 다이얼로그가 아닌 plain input(그라운딩 확認 — 이 코드베이스에
          MoneyInput류 0건, ScheduleAtDialog는 datetime 전용). 통화는 조직 정책값을
          라벨로만 보이고 피커는 없다(§19-7). 입력/변환은 큰단위(major) — §19-1. */}
      {/* PO REQUIRED②(2026-09-05) — 입력은 generationBudgetUsable일 때만(통화를 모르는
          채 숫자를 입력받지 않는다). GenerationBudgetIndicator는 항상 그린다 — 그
          컴포넌트가 loading/failed/정책없음/정상을 이미 스스로 갈라 보여준다. */}
      <div className="flex items-center gap-2">
        {generationBudgetUsable ? (
          <>
            <label htmlFor="channel-post-estimated-cost" className="text-xs text-muted-foreground">
              {t('generationBudgetEstimatedCostLabel')}
            </label>
            <input
              id="channel-post-estimated-cost"
              type="number"
              min={0}
              step={1}
              value={estimatedCostInput}
              onChange={(e) => setEstimatedCostInput(e.target.value)}
              className="w-28 rounded-md border border-border bg-background px-2 py-1 text-base lg:text-sm"
              data-testid="channel-post-estimated-cost-input"
            />
            <span className="text-xs text-muted-foreground">{generationBudgetCurrency}</span>
          </>
        ) : null}
        <GenerationBudgetIndicator state={genBudget} variant="compact" />
        {/* story #3808(Phase3·3-3 PR5a, 페드루 PO 確定 2026-09-12) — X 종량 API
            지출 잔량. generationBudget과 달리 사용자 입력(예상 비용) 칸이 없다 —
            X 단가는 서버가 세그먼트 수로 자동 계산하는 값이라 "예상"을 사람이
            적을 자리 자체가 없다(GenerationBudgetIndicator 옆 input과 다른 축).
            x/x_sandbox 채널 draft에서만 렌더(다른 채널은 정책 자체가 없다). */}
        {draft.channel === 'x' || draft.channel === 'x_sandbox' ? (
          <ApiUsageBudgetIndicator state={apiUsageBudget} variant="compact" />
        ) : null}
      </div>
      <div className="flex gap-2">
        <Button onClick={handleSave} disabled={saving || imageUploadInProgress || videoUploadInProgress} data-testid="channel-post-save-button">
          {saving ? tc('saving') : t('editSaveCta')}
        </Button>
        <Button
          onClick={() => void handleSubmitForApproval()}
          disabled={submitting || isOverLimit || hasBlockingViolations || hasThreadBlockingIssue || imageUploadInProgress || videoUploadInProgress || imageRequiredAndMissing || videoRequiredAndMissing || youtubeTitleMissing || youtubeTagsTooLong}
          data-testid="channel-post-submit-button"
        >
          {submitting ? t('submitPendingCta') : t('submitCta')}
        </Button>
        {/* story #3422 ②-d — 예약 상신(doc §11 T8 "상신 시 scheduled_at 입력"). 즉시
            상신과 같은 게이팅(isOverLimit)을 공유 — 한도 초과면 예약도 막는다. B4(페드루
            PO, 2026-09-04 13:26Z) — command_status가 pending/blocked면 새 예약도 막는다
            (즉시 상신은 이 게이팅 밖 — PO 지시가 발행·예약 상신 둘로 명시). */}
        <Button
          variant="outline"
          onClick={() => setScheduleDialogOpen(true)}
          disabled={submitting || isOverLimit || hasBlockingViolations || hasThreadBlockingIssue || blockedByCommandInFlight || imageUploadInProgress || videoUploadInProgress || imageRequiredAndMissing || videoRequiredAndMissing || youtubeTitleMissing || youtubeTagsTooLong}
          data-testid="channel-post-schedule-submit-button"
        >
          {t('channelPostsScheduleSubmitCta')}
        </Button>
      </div>
      <ScheduleAtDialog
        open={scheduleDialogOpen}
        onOpenChange={(next) => { setScheduleDialogOpen(next); if (!next) setScheduleServerError(null); }}
        onSubmit={(iso) => void handleSubmitForApproval(iso)}
        submitting={submitting}
        serverError={scheduleServerError}
      />
      {/* story #3517(BE #3867 조각②, PO 確定 2026-09-05) — 댓글 「스토리로 전환」·「답변」. */}
      {convertToTaskComment ? (
        <CommentConvertToTaskDialog
          postTitle={commentsPostTitle}
          comment={convertToTaskComment}
          onClose={() => setConvertToTaskComment(null)}
          onSubmit={handleConvertToTaskSubmit}
        />
      ) : null}
      {replyComment ? (
        <CommentReplyDialog
          comment={replyComment}
          onClose={() => {
            setReplyComment(null); setReplyPrefillText(undefined); setReplyPrefillFetchFailed(false);
            setContinuingReplyDraft(null); setContinuingReplyDraftPrefillFetchFailed(false);
          }}
          onCreateDraft={handleCreateReplyDraft}
          onSubmit={handleSubmitReply}
          initialText={replyPrefillText}
          prefillFetchFailed={replyPrefillFetchFailed}
          initialDraft={continuingReplyDraft ?? undefined}
          draftPrefillFetchFailed={continuingReplyDraftPrefillFetchFailed}
          onFetchReplyText={(replyId) => handleFetchReplyText(replyComment.id, replyId)}
        />
      ) : null}
      {/* AC6 — 비활성 이유는 버튼 밖에 둔다(라벨 안에 넣으면 disabled:opacity-50에
          워시된다, Phase 0 실측). */}
      {isOverLimit ? (
        <p className="text-xs text-muted-foreground" data-testid="channel-post-over-limit-reason">
          {t('channelPostsOverLimitReason')}
        </p>
      ) : null}
      {/* story #3472 2부(§16-7) — "그래서 못 한다"는 버튼 밖·비활성(§17-13과 같은 규율).
          "필드 아래"(무엇이 걸렸나)와 자리가 다르다 — 여기는 개수만 세고 가리킨다.
          story #3483 — 공용 컴포넌트로. */}
      {!isOverLimit && hasBlockingViolations ? (
        <ContentRuleSubmitBlockedReason count={violations.length} testId="channel-post-rule-violation-blocked-reason" t={t} />
      ) : null}
      {/* B2(페드루 PO, 2026-09-04 13:27Z) — 이미지 업로드 진행 중엔 저장/상신이 왜
          막혔는지 버튼 밖에 밝힌다(isOverLimit과 동시에 뜰 수 있어 둘 다 없을 때만). */}
      {!isOverLimit && !hasBlockingViolations && imageUploadInProgress ? (
        <p className="text-xs text-muted-foreground" data-testid="channel-post-image-upload-in-progress-reason">
          {t('channelPostsImageUploadInProgressReason')}
        </p>
      ) : null}
      {/* story #3556(§17-23③, 유나 確定) — 영상 업로드 中엔 저장/상신이 왜 막혔는지
          버튼 밖에 밝힌다(B2와 동형 이유·자리). */}
      {!isOverLimit && !hasBlockingViolations && videoUploadInProgress ? (
        <p className="text-xs text-muted-foreground" data-testid="channel-post-video-upload-in-progress-reason">
          {t('channelPostsVideoUploadInProgressReason')}
        </p>
      ) : null}
      {/* story #3538(유나 §17-16⑤ PO 確定 2026-09-06) — 「업로드 중」 바로 뒤(이미
          업로드 中일 때 두 조건이 동시에 참일 수 있는데, imageRequiredAndMissing 자체가
          !imageUploadInProgress를 이미 조건에 넣어 두 줄 동시 노출을 막는다). 개수는
          말하지 않는다(계약은 image_required: boolean뿐). */}
      {!isOverLimit && !hasBlockingViolations && imageRequiredAndMissing ? (
        <p className="text-xs text-muted-foreground" data-testid="channel-post-image-required-reason">
          {t('channelPostsImageRequiredReason')}
        </p>
      ) : null}
      {/* story #3815(PR4) — image_required 배너와 동형 자리·관례(영상 필수 채널,
          업로드 中엔 이 사유를 안 보인다 — videoRequiredAndMissing 자체가
          !videoUploadInProgress를 조건에 넣어 위 진행-中 배너와 동시 노출을 막는다). */}
      {!isOverLimit && !hasBlockingViolations && videoRequiredAndMissing ? (
        <p className="text-xs text-muted-foreground" data-testid="channel-post-video-required-reason">
          {t('channelPostsVideoRequiredReason')}
        </p>
      ) : null}
      {/* story #3815(PR4) — YouTube 제목 필수(youtube_metadata_required 채널만). */}
      {!isOverLimit && !hasBlockingViolations && youtubeTitleMissing ? (
        <p className="text-xs text-muted-foreground" data-testid="channel-post-youtube-title-required-reason">
          {t('channelPostsYoutubeTitleRequiredReason')}
        </p>
      ) : null}
      {/* story #3815 PR4 그라운딩(2026-09-12, BE 4225 실측) — 태그 합 500자 초과는
          BE가 어디서도 catch 안 하는 예외라(맨 500 사각) 상신 자체를 막는다. */}
      {!isOverLimit && !hasBlockingViolations && youtubeTagsTooLong ? (
        <p className="text-xs text-muted-foreground" data-testid="channel-post-youtube-tags-too-long-reason">
          {t('channelPostsYoutubeTagsTooLongReason')}
        </p>
      ) : null}
      {!isOverLimit && !hasBlockingViolations && blockedByCommandInFlight ? (
        <p className="text-xs text-muted-foreground" data-testid="channel-post-schedule-submit-command-inflight-reason">
          {t.rich(commandInFlightReasonKey, {
            link: (chunks) => <Link href={connectRulesHref} className="underline">{chunks}</Link>,
          })}
        </p>
      ) : null}

      {genBudgetExceeded ? (
        <GenerationBudgetExceededBanner
          limitMinor={genBudgetExceeded.limitMinor}
          spentMinor={genBudgetExceeded.spentMinor}
          estimatedCostMinor={genBudgetExceeded.estimatedCostMinor}
          remainingMinor={genBudgetExceeded.remainingMinor}
          currency={genBudgetExceeded.currency}
        />
      ) : null}

      {apiUsageBudgetExceeded ? (
        <ApiUsageBudgetExceededBanner
          limitMinor={apiUsageBudgetExceeded.limitMinor}
          spentMinor={apiUsageBudgetExceeded.spentMinor}
          estimatedCostMinor={apiUsageBudgetExceeded.estimatedCostMinor}
          remainingMinor={apiUsageBudgetExceeded.remainingMinor}
          currency={apiUsageBudgetExceeded.currency}
        />
      ) : null}

      {submitResult ? (
        submitResult.type === 'success' ? (
          <Alert role="status">
            <AlertDescription>
              {t('submitSuccess')}{' '}
              {/* 대상-프로젝트: 제출 응답은 게이트 id만 준다(채널 게시물 초안은 조직 단위 · 게이트 상세가 자기 프로젝트로 연다). */}
              <Link href={flatHref(`/gates/${submitResult.gateId}`)} className="underline">{t('submitGateLink')}</Link>
            </AlertDescription>
          </Alert>
        ) : (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              {submitResult.text}
              {submitResult.heldByDraftId ? (
                <>
                  {' '}
                  <Link href={flatHref(`/content/channel-posts/${submitResult.heldByDraftId}`)} className="underline">
                    {t('errorGateAlreadyHeldLink')}
                  </Link>
                </>
              ) : null}
            </AlertDescription>
            <RawDetailsToggle raw={submitResult.raw} label={t('errorRawDetailsToggle')} />
          </Alert>
        )
      ) : null}
    </div>
  );
}
