'use client';

import { useCallback, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PanelLeftOpen } from 'lucide-react';
import { ChatListView } from '@/components/chat/chat-list-view';
import { ChatListSkeleton } from '@/components/chat/chat-list-skeleton';
import { useDashboardContext } from '../../dashboard/dashboard-shell';
import { useFocusTrap } from '@/hooks/use-focus-trap';
import { useChatBlockAnsweredSse } from '@/hooks/use-chat-block-answered-sse';
import { useChatMessageDeletedSse } from '@/hooks/use-chat-message-deleted-sse';
import { useChatMessageUpdatedSse } from '@/hooks/use-chat-message-updated-sse';
import { ChatRailProvider, useChatRail } from './chat-rail-context';
import { isNoProjectAtAll } from './no-project';

/**
 * story #2921 S1(P0-C, 챗 리디자인 시안 §S1) — D04 「Chat 분리=맥락 두동강」 처방 골격.
 * 현행 `/chats`(L1 리스트)↔`/chats/[id]`(L2/L3)는 완전히 분리된 라우트라 대화 하나를 열면
 * 리스트가 화면에서 통째로 사라졌다(전체 페이지 전환, 회귀 0 근거는 story 그라운딩 참고).
 * 이 layout이 두 라우트를 감싸 **데스크톱(lg↑)은 영구 스플릿뷰**(리스트 270px 고정 좌 레일 +
 * 대화 우 outlet, 동시에 보임)로 봉합한다 — **모바일은 시안 §S1 명시대로 현행 그대로**
 * (좁은 폭에서는 라우트별로 한쪽만 전체화면, 기존 UX 무변경).
 *
 * `ChatListView`(리스트 본체)를 이 layout이 유일하게 마운트한다 — `/chats/page.tsx`는 더는
 * 리스트를 안 그린다(데스크톱 빈 상태만). 두 라우트가 각자 리스트를 따로 마운트하면 SSE
 * 구독·fetch가 이중으로 뜬다(이 세션 초반부터 반복된 "구독 중복" 사고 클래스) — 단일 마운트
 * 지점 하나로 그 위험 자체를 구조적으로 없앤다.
 */
export default function ChatsLayout({ children }: { children: React.ReactNode }) {
  return (
    <ChatRailProvider>
      <ChatsLayoutBody>{children}</ChatsLayoutBody>
    </ChatRailProvider>
  );
}

function ChatsLayoutBody({ children }: { children: React.ReactNode }) {
  const t = useTranslations('chats');
  const tc = useTranslations('common');
  const pathname = usePathname();
  useChatBlockAnsweredSse(); // story 5062 (K2) — a press on a card (another tab · another person) turns the open card into its answer (mounted once, here)
  useChatMessageDeletedSse(); // story 4903 AC3 — another person's delete reaches the open room · thread · list (mounted once, here)
  useChatMessageUpdatedSse(); // story 5066 (K5c-2) — an agent's update of a card in place reaches the open room (mounted once, here)
  const dashboardCtx = useDashboardContext();
  const { currentTeamMemberId, projectId } = dashboardCtx;
  const [showModal, setShowModal] = useState(false);
  const { railMode, toggleManualExpand, roomsAreOrgWide } = useChatRail();
  // a room is filed under a project unless the server serves the organization's rooms as a whole — it then lets one be made with none («조직(프로젝트 없음)»).
  // So with no project at all «새 대화» is there when the list was answered org-wide, and hidden on an older server (where the window could not create anything).
  const canStartRoom = !isNoProjectAtAll(dashboardCtx) || roomsAreOrgWide;
  // story #2921 S6 후속(유나 design:changes 2026-08-22, CI a11y 가드 지적 처방) — overlay는
  // 모바일 드로어와 동형인데 접근 가능한 dialog 시맨틱이 없었다(「손수 구현된 모달」로 CI가
  // 정당하게 잡음). 당시 contextual-panel-layout.tsx의 반응형 드로어와 같은 useFocusTrap
  // 배선을 재사용했다(사본 분화 금지) — Tab 순환+Esc 닫힘+포커스 반환. (그 드로어는 story 4831에서 바탕 Sheet로 옮겼다 — 이 레일은 같은
  // 요소가 docked ↔ overlay로 모양만 바뀌어 포털(Sheet)로 옮기면 목록 상태가 사라지므로 useFocusTrap에 남는다.)
  const closeOverlay = useCallback(() => toggleManualExpand(), [toggleManualExpand]);
  const trapRef = useFocusTrap(railMode === 'overlay', closeOverlay);

  // `/chats` 정확히 그 경로일 때만 "리스트가 곧 전체화면"인 모바일 상태 — `/chats/[id]`류는
  // 전부 대화 쪽이 전체화면이다(이미 열람 중인 대화 화면에 리스트를 노출하지 않는다, 기존
  // 라우트 전환 UX 그대로 계승).
  const isListRoute = pathname === '/chats';

  // story #4762 (AC2) — «known to have no project» is an answer, not «still loading»: a person with no project at all used to wait on this «Loading…» for ever (4758: 7 minutes);
  // the loading line stays only for a person whose own member id is not known yet.
  // story 4847 — the layout no longer stops anybody: the list is the organization's rooms, and a person with no project may still have rooms (a room outlives its project).
  // The «no project yet» line is the LIST's empty state now (chat-list-view.tsx: no project and no room read) — a stop here would keep that person from rooms they have.
  if (!currentTeamMemberId) {
    // story #3788(B-④, 유나 定) — 「없다」 부품(EmptyState)으로 「아직 모른다」(로딩)를 그리지
    // 않는다(3784와 같은 축). 값은 story #3783이 common.loading을 정본화하면 자동으로 따라온다.
    return (
      <ChatListSkeleton label={tc('loading')} />
    );
  }

  // story #2921 S6(유나 확定) — railMode==='collapsed'일 때만 lg:hidden을 얹어 xl 미만~lg
  // 구간에서 숨긴다. xl:flex를 항상 정적으로 얹어 두어 xl↑에서는 railMode 계산이 어떻든 항상
  // 보인다(①rail은 절대 안 접힘의 이중 안전장치 — Tailwind가 브레이크포인트를 sm→2xl 오름차순
  // 소스 순서로 컴파일하므로 xl:flex가 lg:hidden을 폭 ≥1280에서 CSS 캐스케이드로 자연히 이긴다).
  // railMode==='overlay'는 고정 오버레이로 뜬다 — main/reading 폭을 다시 누르지 않는다(③④).
  // story 4887 (UI-4 P6-b) — the list slot is 248 px between lg and xl and 270 from xl up. Measured over ten rows of the real list: 232 px and up cuts exactly what 270 cuts, 224 px newly cuts the short computer name P2-e made readable — but the CI's Linux fallback font needs 41 px for «SYJ-Mac» where a Mac needs 36, and at 232 it showed 32 of 41; so 248 (7 px of margin on the wider font, 17 px on the Mac) instead of the 232 edge. It gives the room body +22 px next to an open thread.
  // story 5031 (C1 step 2b, kit numbers): the list slot is 400 from xl up (the kit's chat list = the place's navigation column), the thread slot 256. A 400 list + an opened reading panel (480–720) no longer leaves the conversation its room
  // below 2xl (1536), so the list folds (collapsed · overlay) while reading is open up to 2xl; `2xl:flex` is the always-visible safety (was `xl:flex`).
  const railHiddenClass = railMode === 'collapsed' ? 'lg:hidden' : '';
  // story #2921 S6 후속(PO dev 라이브 실측, 2026-08-22) — 이 fixed 분기 컨테이너에 배경이
  // 없어(rail 자신의 base className은 border-border만 지정하고 bg-*는 어디에도 없다) docked
  // 상태(문서 흐름 안, 뒤에 아무것도 없음)에선 안 보이던 투명 배경이 overlay(뒤에 GNB가
  // 그대로 있는 fixed 오버레이)에서 GNB 텍스트와 겹쳐 가독을 깼다. bg-background(불투명 판)
  // +border-r border-border(docked의 lg:border-r는 overlay 폭 구간(<1280)에서도 이미
  // 걸리지만, 이 분기 자체에 명시해 향후 base className 리팩터에도 안전하게 둔다).
  // story #3007(로드맵 P2·PR-E, L1) — 모바일 드로어는 floating이라 shadow-xl 리터럴 대신
  // --elev-overlay.
  const railOverlayClass = railMode === 'overlay'
    ? 'fixed inset-y-0 left-0 z-40 w-[270px] bg-ds-background shadow-[var(--elev-overlay)] border-r border-border lg:!flex lg:!w-[270px] 2xl:static 2xl:z-auto 2xl:w-100 2xl:shadow-none'
    : '';

  return (
    // P0 핫픽스(선생님 실사용 2026-09-22 03:24Z, 페드루 PO 라이브 사슬 실측) — #4130이
    // dashboard-shell 콘텐츠 열에서 min-h-0를 빼 그 열이 내용 높이로 자라게 했는데, 이
    // 루트가 `flex-1`(부모 캡에 기대는 방식)만 쓰고 있어 그 캡을 잃었다 → 아래 chat-view
    // 내부 스크롤러(min-h-0 flex-1 overflow-y-auto)가 내용 높이로 자라 내부 스크롤이 안
    // 생기고, 맨 위 sentinel이 IntersectionObserver root(그 스크롤러) 박스 안에 항상
    // 들어있어 handleLoadMore가 hasMore 꺼질 때까지 연속 발화 → 무한 backfill+바깥 셸
    // 스크롤러가 계속 자람(짧은 방은 안 튀어 #4130 감사 20파일에서 빠졌다). #4130/#4131이
    // docs·goals·settings·inbox에 이미 쓴 것과 같은 처방 — 부모 캡 의존(`flex-1`) 대신
    // 명시 높이 앵커(`h-[calc(100svh-var(--shell-chrome-h))]`, TopBar+모바일 탭바 SSOT
    // 변수)로 이 열 자신이 뷰포트 상한을 스스로 갖는다(부모 사슬이 흔들려도 무관).
    <div className="flex h-[calc(100svh-var(--shell-chrome-h))] min-h-0 overflow-hidden">
      {/* story #2921 S6 — collapsed 상태에서 backdrop 클릭으로 오버레이를 다시 접는다(overlay일
          때만 존재, 데스크톱 전용이라 모바일 기존 동작과 안 겹침). 장식용 click-catcher일 뿐
          실제 콘텐츠(rail 자신)가 role="dialog"를 지므로 접근성 트리에서 뺀다(aria-hidden). */}
      {railMode === 'overlay' && (
        <button
          type="button"
          aria-hidden="true"
          tabIndex={-1}
          onClick={toggleManualExpand}
          className="fixed inset-0 z-30 hidden bg-scrim-1 lg:block 2xl:hidden"
        />
      )}

      {/* 리스트 레일 — 모바일은 `/chats`일 때만 전체화면(현행 유지), 데스크톱(lg↑)은 항상
          270px 고정 폭으로 보인다(§S1 확定 수치). §S6: xl 미만에서 reading이 열리면 자동
          숨김(collapsed)·토글로 오버레이(overlay) 재호출 가능 — overlay일 때만 dialog
          시맨틱(role/aria-modal/aria-labelledby)을 얹는다(평소엔 모달이 아니라 부여 안 함). */}
      <div
        ref={trapRef}
        data-testid="chat-rail"
        tabIndex={-1}
        role={railMode === 'overlay' ? 'dialog' : undefined}
        aria-modal={railMode === 'overlay' ? true : undefined}
        aria-labelledby={railMode === 'overlay' ? 'chat-rail-heading' : undefined}
        className={`${isListRoute ? 'flex' : 'hidden'} lg:flex min-h-0 w-full flex-col overflow-hidden border-border outline-none lg:w-62 xl:w-100 lg:shrink-0 lg:border-r ${railHiddenClass} 2xl:flex ${railOverlayClass}`}
      >
        {/* story 4887 (UI-4 screen PR) — the head «대화 N · + · ⋯» lives in the list itself now (it owns the count, the filters and the new-room modal state) */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ChatListView
            projectId={projectId || null}
            currentTeamMemberId={currentTeamMemberId}
            open={showModal}
            onOpenChange={setShowModal}
            headingLevel={isListRoute ? 1 : 2}
            canStartRoom={canStartRoom}
          />
        </div>
      </div>

      {/* story #2921 S6 후속(카디르 #3337 QA, 2026-08-22 라이브 키보드 재현 HIGH 발견) —
          railMode==='collapsed'일 때만 보이는 재호출 토글. 예전엔 이 버튼을 조건부로
          마운트/언마운트했는데(`{railMode==='collapsed' && (...)}`), overlay가 Esc로 닫힐 때
          useFocusTrap의 "이전 포커스 노드로 복귀" 전제(그 DOM 노드가 안정적으로 존재)가
          깨졌다 — 트리거가 이미 언마운트된 상태라 focus()가 조용히 no-op되고 포커스가
          숨겨진 rail 안 「새 대화」 버튼으로 새 나갔다. 처방: 항상 마운트하고 CSS로만
          숨긴다(`!hidden`, display:none — 네이티브 hidden 속성이 아니라 Tailwind 클래스로
          강제해야 lg:block과의 특이도 경쟁에서 확実히 이긴다). display:none 요소는 자동으로
          tab 순서·접근성 트리에서 빠지므로 inert 속성 없이도 동일 효과 — DOM 노드 자체가
          안 사라지는 것만으로 useFocusTrap의 ref가 계속 유효해진다. */}
      <button
        type="button"
        aria-label={t('expandRail')}
        onClick={toggleManualExpand} aria-expanded={railMode !== 'collapsed'}
        className={`fixed left-0 top-1/2 z-30 hidden -translate-y-1/2 rounded-r-md border border-l-0 border-border bg-card p-1.5 text-muted-foreground shadow-sm transition hover:text-foreground lg:block 2xl:hidden ${railMode !== 'collapsed' ? '!hidden' : ''}`}
      >
        <PanelLeftOpen className="size-ds-icon-sm" />
      </button>

      {/* 대화 outlet — 모바일은 리스트가 아닌 라우트(`/chats/[id]`)일 때만 전체화면, 데스크톱은
          항상 리스트 옆에 병렬로 보인다. */}
      <div data-testid="chat-outlet" className={`${isListRoute ? 'hidden' : 'flex'} lg:flex min-h-0 flex-1 flex-col overflow-hidden`}>
        {children}
      </div>
    </div>
  );
}
