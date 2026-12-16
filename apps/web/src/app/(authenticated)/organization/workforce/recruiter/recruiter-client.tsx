'use client';

import { firstGraphemes } from '@/lib/first-graphemes';
import { VerifyPromptCopyFailedPanel } from '@/app/onboarding/verify-prompt-copy-failed-panel';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { memberOptionLabels } from '@/lib/member-display';
import {
  Check, CheckCircle2, Copy, Download, RefreshCw, ChevronLeft, Info, Sparkles,
  Palette, Cog, Search, ClipboardList, Briefcase, IdCard, RotateCw, Loader2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { SectionCard, SectionCardBody } from '@/components/ui/section-card';
import { cardVariants } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { TopBarSlot } from '@/components/nav/top-bar-slot';
import { useChatsHref } from '@/app/dashboard/dashboard-shell';
import { cn } from '@/lib/utils';
import { Stepper } from '@/components/ds/stepper'; // story 4889 (W3)
import { Banner } from '@/components/ds/banner';
import { Button as DsButton } from '@/components/ds/button';
import { pickEulReulJosa, pickEunNeunJosa } from '@/lib/korean-particle';
import { VerifyRail, useVerificationRail } from '@/app/onboarding/verify-rail';
import { emitOnboardingEvent, beaconOnboardingEvent } from '@/app/onboarding/onboarding-telemetry';
import type { RoleTemplateSummary, RecruitResponse, McpConfigBundle, RuntimeCapabilityItem } from '@/services/recruit';
import { RUNTIME_CAPABILITIES_FALLBACK, RUNTIME_GUIDE_FILENAME_FALLBACK, KIT_FILENAME, resolveRuntimeWakeInfo, RUNTIME_CONNECT_CLI, resolveConnectConfirm } from '@/services/recruit';
import type { PresenceStatus } from '@/components/chat/presence-dot';
import { fetchWithAuth } from '@/lib/db/client';
import { isSystemPublisher } from '@/lib/runtime-capabilities';
import { desktopApp, subscribeDesktopApp, pickFolderTrace, type SprintableDesktop, type DesktopRuntimeFound } from '@/lib/desktop-app';
import { FolderTraceCard } from '@/components/desktop/folder-trace-card';
import { useFolderTraces } from '@/components/desktop/use-folder-traces';
import { appSetupLink } from '@/lib/auth/native-return-app';
import { clearRecruitResume, loadRecruitResume, saveRecruitResume } from './recruit-resume';
import { FilterBar } from '@/components/ds/filter-bar';
import { DesktopDownloadCard } from '@/components/desktop/desktop-download-card';
import { copyTextSafely } from '@/lib/clipboard';
import { buildCodexConfigToml } from '@/lib/codex-mcp-config';
import { useFlatHref } from '@/hooks/use-flat-href';
import { AgentLimitBanner } from '@/components/agents/agent-limit-banner';
import { agentLimitOf, type AgentLimit } from '@/lib/agent-limit';
import { pressLeavesPage } from '@/lib/agents-window-rules';
import { useOrgRemoteControl, connectedSetupsOf } from '@/lib/org-remote-control';

// ─── 상수/헬퍼 ──────────────────────────────────────────────────────────────

/** story 4680 (PO 5065 ①): how the recruit's end screen offers «start on this computer» — only for a runtime the desktop app runs
 * (`desktop_runtime` set: claude-code · codex): inside the app the bridge's hand (`app`), in a browser the app link (`link`); any
 * other runtime (cursor · gemini · connector …) → null = the screen exactly as before (the app could not even choose that agent). */
export function startHereMode(inApp: boolean, chosen: Pick<RuntimeCapabilityItem, 'desktop_runtime'> | undefined): 'app' | 'link' | null {
  if (!chosen?.desktop_runtime) return null;
  return inApp ? 'app' : 'link';
}

/** story 4973: the runtime a person last chose on this computer — the next recruit starts from it (inside the app a person with two tools should not have to choose again).
 *  A tool the app no longer finds is never forced: the caller keeps only a value that is among the found ones. Storage can be absent or refuse (private window · blocked): then there is simply no memory. */
const LAST_RUNTIME_KEY = 'sprintable.recruiter.lastRuntime';
export function readLastRuntime(): string | null {
  try { return window.localStorage.getItem(LAST_RUNTIME_KEY); } catch { return null; }
}
export function rememberRuntime(slug: string): void {
  try { window.localStorage.setItem(LAST_RUNTIME_KEY, slug); } catch { /* no memory */ }
}

/** story 4680 (D2): the app's «found on this computer» list matched to the server's capabilities by `desktop_runtime` (the one table,
 * agent_runtime.DESKTOP_RUNTIME_TYPES) — in the app's order; a found runtime the server has no capability for is left out. */
export function foundRuntimes(found: readonly DesktopRuntimeFound[], caps: readonly RuntimeCapabilityItem[]): { found: DesktopRuntimeFound; cap: RuntimeCapabilityItem }[] {
  return found.flatMap((f) => {
    const cap = caps.find((c) => c.desktop_runtime === f.runtime);
    return cap ? [{ found: f, cap }] : [];
  });
}

// story d82c1092(생성경로 단일화): 5-step(직무›스코프›실행환경›번들›검증). equip-skip(역할 없이)
// 경로는 3(직무·스코프·완료)만 쓰고 STEP3을 "결과" 화면으로 재사용한다(runtime 스텝 스킵).
type Step = 1 | 2 | 3 | 4 | 5;

const CATEGORY_ICON: Record<string, typeof Palette> = {
  frontend: Palette,
  backend: Cog,
  qa: Search,
  pm: ClipboardList,
};

/**
 * rotate 후 실 key 를 mcp_config 에 치환 — 재조립 아닌 필드 치환(connect-step renderArtifact 원칙 동형).
 * 까심 QA RC HIGH①+②: transport별 키 위치가 다르다 — http는 `headers.Authorization`(Bearer 접두),
 * stdio는 `env.AGENT_API_KEY`(접두 없음). 하나만 처리하면 다른 transport에서 화면 키가 조용히
 * stale(회전된 옛 키 그대로 노출)해진다 — 둘 다 처리하고, 어느 쪽도 못 찾으면 null(호출부가 에러로 취급).
 */
export function spliceApiKey(bundle: McpConfigBundle, newKey: string): McpConfigBundle | null {
  const server = bundle.mcpServers['sprintable-mcp'];
  if (server.headers && 'Authorization' in server.headers) {
    return {
      mcpServers: {
        'sprintable-mcp': { ...server, headers: { ...server.headers, Authorization: `Bearer ${newKey}` } },
      },
    };
  }
  if (server.env && 'AGENT_API_KEY' in server.env) {
    return {
      mcpServers: {
        'sprintable-mcp': { ...server, env: { ...server.env, AGENT_API_KEY: newKey } },
      },
    };
  }
  return null;
}

/**
 * E-RECRUIT S6 — `runtime-capabilities` 응답을 STEP2 두 섹션(지원됨/곧지원)으로 분리.
 * 순서는 응답 순서 그대로 보존(BE가 이미 카탈로그 표시 순서로 정렬해 반환한다고 가정 — 재정렬 안 함).
 */
export function splitRuntimeCapabilities(
  items: RuntimeCapabilityItem[],
): { supported: RuntimeCapabilityItem[]; comingSoon: RuntimeCapabilityItem[] } {
  return {
    supported: items.filter((r) => r.supported),
    comingSoon: items.filter((r) => !r.supported),
  };
}

/**
 * 현재 선택된 runtime이 로드된 지원목록에 없으면(예: 기본값 'claude-code'가 이 환경서 미지원)
 * 첫 지원 런타임으로 보정 — recruit() 400 방지. 지원목록이 비어있으면 현재값 그대로 유지(호출부가
 * "지원 런타임 0개" 상태를 별도로 처리해야 하는 엣지케이스 — 현재는 로딩 실패 폴백이 항상 최소 1개
 * 지원 항목을 포함하므로 실무에선 발생 안 함).
 */
export function pickDefaultRuntime(supported: RuntimeCapabilityItem[], current: string): string {
  if (supported.length === 0) return current;
  if (supported.some((r) => r.slug === current)) return current;
  return supported[0].slug;
}

/**
 * 채용 kit 다운로드/표시 파일명 — 항상 `KIT_FILENAME`(런타임 무관 상수). 회귀가드(까심 QA RC,
 * 2026-07-08): 이 함수가 `runtime`/`runtimeCapabilities`를 받고도 입력과 무관하게 상수만
 * 반환하는 게 의도다 — 예전엔 여기서 `prompt_file`(CLAUDE.md/AGENTS.md/GEMINI.md 런타임별
 * 리터럴)을 읽어서 유저 정체성 파일 덮어쓰기 버그를 냈다. BE #1967이 사후 재발급 엔드포인트만
 * 고치고 이 채용 위저드는 놓쳐 한 번 재발했다(§0 참고) — "더 정확한 파일명"으로 되돌리고 싶은
 * 유혹을 아래 테스트가 막는다. 시그니처는 호출부 변경을 최소화하려 유지.
 */
export function resolveKitFilename(
  _runtime: string,
  _runtimeCapabilities: RuntimeCapabilityItem[] | null,
): string {
  return KIT_FILENAME;
}

/**
 * story #2792 design:changes(카디르 QA, 2026-08-02) — STEP5 상단 안내문이 mcp_config 유무로만
 * 갈리고 transport는 안 봤다. `verifyGuideMcp`("도구를 호출해야 검증이 완료된다")는 http
 * heartbeat 축에만 인과적으로 맞는 문장(agent_verify.py — stdio는 SSE 연결만으로 자동 ack)이라
 * stdio에 그대로 쓰면 없는 요구를 있다고 말하는 것이다. `showVerifyExamplePrompt`(verify-rail.tsx)
 * 와 같은 근거·같은 축.
 */
export function resolveVerifyGuideKey(
  hasMcpConfig: boolean,
  transport: 'http' | 'stdio' | null,
): 'verifyGuideConnector' | 'verifyGuideMcp' | 'verifyGuideMcpStdio' {
  if (!hasMcpConfig) return 'verifyGuideConnector';
  return transport === 'http' ? 'verifyGuideMcp' : 'verifyGuideMcpStdio';
}

/**
 * story #4180(E-PROD-ESC·온보딩) — Codex CLI는 `.mcp.json`을 읽지 않는다(`.codex/config.toml`
 * TOML, learn.chatgpt.com/docs/extend/mcp?surface=cli 실측 2026-09-23). BE `mcp_config`는 여전히
 * JSON(SSOT, `agent_onboarding_config.py`)이라 값 생성은 그대로 두고, 이 화면(채용 결과 카드)이
 * 렌더할 때만 파일명·포맷을 런타임별로 가른다 — 다른 런타임은 이 함수 반환값이 그대로
 * `.mcp.json`(기존과 byte-identical)이라 무회귀.
 */
export function resolveMcpConfigFilename(runtime: string): string {
  return runtime === 'codex' ? 'config.toml' : '.mcp.json';
}

// 유나 design·PO 처방(PR 4542) — 에이전트 전용 키가 든 조각이라 전역(~/.codex) 경로는 안내하지
// 않는다. 신뢰 버튼명은 Codex 앱·버전마다 달라(CLI 0.153.4 실측 «Yes, continue») 이름 대신
// 행동으로 쓴다 — 버튼명을 i18n에 박지 말 것.
const CODEX_PATH_NOTE_PARAMS = { path: '.codex/config.toml' };

/** resolveMcpConfigFilename과 같은 가드(runtime==='codex') — 파일명·본문 포맷이 한 조건에서
 * 갈라지므로 한쪽만 바뀌는 회귀(파일명은 config.toml인데 본문은 여전히 JSON 등)를 막기 위해
 * 별도 함수로 뽑아 직접 테스트한다(이 파일 컴포넌트 전체 마운트 테스트는 없다는 기존 관례). */
export function buildMcpConfigText(mcpConfig: McpConfigBundle, runtime: string): string {
  return runtime === 'codex' ? buildCodexConfigToml(mcpConfig) : JSON.stringify(mcpConfig, null, 2);
}

export interface RoleGroup {
  label: string;
  roles: RoleTemplateSummary[];
}

/**
 * 선생님 피드백(2026-07-07, ~110직군): STEP1 role 카탈로그가 플랫이라 탐색 불가 — division(없으면
 * category로 폴백)으로 그루핑 + 검색(name/description/category/division 부분일치, 대소문자 무시).
 * 그룹 순서는 BE가 이미 반환한 순서(category, name)에서 처음 등장한 순서를 그대로 보존(재정렬 안 함).
 */
export function groupAndFilterRoleTemplates(roles: RoleTemplateSummary[], query: string): RoleGroup[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? roles.filter((r) =>
        r.name.toLowerCase().includes(q)
        || (r.description ?? '').toLowerCase().includes(q)
        || r.category.toLowerCase().includes(q)
        || (r.division ?? '').toLowerCase().includes(q))
    : roles;

  const order: string[] = [];
  const byLabel = new Map<string, RoleTemplateSummary[]>();
  for (const role of filtered) {
    const label = role.division?.trim() || role.category;
    if (!byLabel.has(label)) { byLabel.set(label, []); order.push(label); }
    byLabel.get(label)!.push(role);
  }
  return order.map((label) => ({ label, roles: byLabel.get(label)! }));
}

/** story 5161 — the agents window narrows the role cards to ONE division at a time (a chip row above the cards); `null` = all. A label that no longer exists shows all (never an empty list from a stale chip). */
export function narrowRoleGroups(groups: RoleGroup[], label: string | null): RoleGroup[] {
  if (!label) return groups;
  const hit = groups.filter((g) => g.label === label);
  return hit.length > 0 ? hit : groups;
}

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ─── 재사용 하위 컴포넌트 ────────────────────────────────────────────────────

/**
 * story 4889 (W3 · AC3 §2 모집 화면째): «지금까지 고른 것» — the side column of the recruit screen. It only SHOWS what the person already chose in the steps (role · scope · runtime · the agent made);
 * nothing in it can be pressed, nothing is new data. Wide: a sticky column at the right of the step panel; phone: a wrapping row of chips above the panel.
 */
function RecruitSummary({ title, empty, items, stacked = false }: { title: string; empty: string; items: { key: string; label: string; value: string | null }[]; stacked?: boolean }) {
  // PO 11-11 (5609 «후»): on a phone, four «not chosen yet» chips above the first question push it down — before anything is chosen the phone shows nothing here (a wide screen keeps its column: there it costs no height)
  const nothingChosen = items.every((it) => !it.value);
  return (
    <aside aria-label={title} data-testid="recruit-summary" className={cn(cardVariants({ surface: 'solid', radius: 'card' }), 'px-3 py-3', stacked ? 'order-last' : 'lg:sticky lg:top-4 lg:order-2', nothingChosen && 'max-lg:hidden')}>
      <p className="mb-2 text-xs font-semibold text-muted-foreground">{title}</p>
      <ul className={cn('m-0 flex list-none flex-wrap gap-2 p-0', !stacked && 'lg:flex-col lg:gap-3')}>
        {items.map((it) => (
          <li key={it.key} data-summary-key={it.key} data-filled={it.value ? 'true' : 'false'} className={cn('min-w-0 rounded-lg bg-ds-surface-sunk px-2.5 py-1.5', !stacked && 'lg:bg-transparent lg:p-0')}>
            <span className="block text-xs text-muted-foreground">{it.label}</span>
            <span className={cn('block break-keep text-sm wrap-anywhere', it.value ? 'font-medium text-foreground' : 'text-muted-foreground')}>{it.value ?? empty}</span>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function CopyDownloadButtons({
  content, filename, copied, onCopied, onDownloaded,
}: { content: string; filename: string; copied: boolean; onCopied: () => void; onDownloaded?: () => void }) {
  const t = useTranslations('recruiter');
  const tc = useTranslations('common');
  // story #3986(클래스 «거짓 성공 표시») — 옛 코드는 실패를 삼키고 피드백 자체가
  // 없었다(성공 표시는 원래 onCopied가 있을 때만 — 로직 유지, 실패만 새로 알린다).
  const [copyFailed, setCopyFailed] = useState(false);
  const handleCopy = async () => {
    const result = await copyTextSafely(content);
    if (!result.ok) {
      setCopyFailed(true);
      setTimeout(() => setCopyFailed(false), 3000);
      return;
    }
    setCopyFailed(false);
    onCopied();
  };
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Button variant="outline" size="sm" onClick={() => void handleCopy()}>
        {copied ? <><Check className="size-ds-icon-md" />{t('copied')}</> : <><Copy className="size-ds-icon-md" />{t('copy')}</>}
      </Button>
      {copyFailed ? <span role="alert" className="text-xs text-destructive">{tc('copyFailedSelectManually')}</span> : null}
      <Button variant="outline" size="sm" onClick={() => { downloadTextFile(filename, content); onDownloaded?.(); }}>
        <Download className="size-ds-icon-md" />{t('download')}
      </Button>
    </div>
  );
}

// story #2434(유나양 design:changes, 2026-08-03) — ②「깨우기」 본문을 별도 컴포넌트로 뽑아
// 렌더 테스트가 거대한 위저드 전체를 마운트하지 않고도 t.rich 출력(특히 태그명/인자명 충돌
// 같은 실렌더 결함)을 직접 잡을 수 있게 한다. 소스 텍스트 매칭 가드만으로는 이 결함이 안
// 잡혔다(초록인데 화면은 빈 괄호) — recruiter-client.wake-method-body.test.tsx 참고.
export function WakeMethodBody({ method, path }: { method: import('@/services/recruit').RuntimeWakeMethod; path: string }) {
  const t = useTranslations('recruiter');
  if (method === 'unknown') return <>{t('kitOrientingWakeBodyUnknown')}</>;
  return (
    <>
      {t.rich(`kitOrientingWakeBody_${method}`, {
        // 태그명(code)이 ICU 인자명(path)과 겹치면 next-intl이 인자 값을 조용히 삼킨다(콘솔
        // 에러도 없음, 실 렌더로만 잡힘) — 반드시 둘을 분리하고 둘 다 넘긴다.
        path,
        code: (chunks) => <span className="font-mono text-editorial-meta break-all text-muted-foreground">{chunks}</span>,
      })}
    </>
  );
}

// story #2377 v1.3 §1.5/⑤(2026-08-05) — ①「연결」 본문을 CLI 기반 런타임(hermes/openclaw 등)
// 전용으로 분리. WakeMethodBody와 같은 이유로 별도 컴포넌트로 뽑는다 — t.rich 태그명(cmd)과
// ICU 인자명(command)을 분리해 next-intl의 조용한 인자 삼킴(WakeMethodBody 주석 참고)을 피한다.
export function ConnectCliBody({ command }: { command: string }) {
  const t = useTranslations('recruiter');
  return (
    <>
      {t.rich('kitOrientingConnectBodyCli', {
        command,
        cmd: (chunks) => <span className="font-mono text-editorial-meta break-all text-muted-foreground">{chunks}</span>,
      })}
    </>
  );
}

// story #2657(디디 그라운딩, 2026-08-14·doc 625bab77 ⓐ) — RUNTIME_CONNECT_CONFIRM(위
// connectConfirm 배지)은 런타임-클래스 정적 스냅샷이라 "지금 이 에이전트"의 실제 리스너
// 부착 여부와 무관하다(#2656 codex 훅-미신뢰가 그 자리). 기존 presence 인프라(GET
// /api/team-members/{id})를 재사용해 별개 축의 라이브 신호를 보여준다 — 병합/치환 금지,
// 정적 배지 옆에 나란히(스펙 doc §ⓐ.4). WakeMethodBody와 같은 이유로 별도 컴포넌트로 뽑아
// 실 렌더 테스트가 폴링·상태전환을 위저드 전체 마운트 없이 잡게 한다.
export function LiveConnectionBadge({ agentId }: { agentId: string }) {
  const t = useTranslations('recruiter');
  const [status, setStatus] = useState<PresenceStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      try {
        const res = await fetchWithAuth(`/api/team-members/${agentId}`);
        if (cancelled) return;
        if (res.ok) {
          const json = await res.json() as { data?: { presence_status?: PresenceStatus | null } };
          const next = json.data?.presence_status ?? null;
          if (cancelled) return;
          setStatus(next);
          // 스펙 doc §ⓐ.3(FE 재량) — 한 번 online 확인되면 폴링 중단.
          if (next === 'online') return;
        }
      } catch { /* graceful — 다음 tick 재시도 */ }
      if (!cancelled) timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [agentId]);

  if (status === 'online') {
    return <Badge variant="success" className="text-micro">{t('connectLiveBadgeOnline')}</Badge>;
  }
  return <Badge variant="chip" className="text-micro">{t('connectLiveBadgePending')}</Badge>;
}

// ─── 메인 컴포넌트 ───────────────────────────────────────────────────────────

interface RecruiterClientProps {
  projectId: string;
  orgId?: string;
  /** IA 통일(story d63d3f73) — `/agents` 채용 탭에 임베드될 때 상위 셸의 TopBarSlot과
   * 경합하지 않도록 자체 TopBarSlot 렌더를 끈다(단일 소유자 원칙 — top-bar-context는 clearSlot이
   * 무조건적이라 두 인스턴스가 동시에 마운트/언마운트되면 레이스가 난다). */
  showTopBar?: boolean;
  /** 임베드 컨텍스트에서 "목록으로" 나가기 — 지정 시 상단에 노출. */
  onExit?: () => void;
  /** story 5161 — drawn inside the chat list's agents window: one column (the «지금까지 고른 것» box sits BELOW the step), and the last step's [완료] closes the window instead of navigating to /chats. */
  inWindow?: boolean;
  /** story 5161 — [완료] in the window: the window closes (no navigation) */
  /** in a window: the window decides whether it really closes (it may ask about an uncopied key first) — `false` = it stayed open, so the hire is not «left» yet */
  onFinish?: () => boolean | void;
  /** story 5161 (AC3) — tells the window whether a key is on the screen and whether it was copied, so a close before the copy asks once */
  onKeyState?: (state: { keyShown: boolean; keyCopied: boolean }) => void;
  /** in a window: a press on a link that would leave the page while the key is shown and not yet kept — the window asks first, and takes the person there only if they leave (the link's own navigation is held back) */
  onLeaveAttempt?: (href: string) => void;
  /** story 5161 (AC4) — the person came back from the app (`?hire=1`): the choices they had made are put back */
  resume?: boolean;
}

/** story 4906 (customer lap ②) — the step's progress row (the right 56px stay free below `lg`: the round support button is fixed at the bottom right of a phone, as in the Today instruction row, story 4762) («다음» · «채용하기») sticks to the bottom of the viewport so it is on the first screen and stays in view while the step scrolls (one scroll: the page) */
const STEP_ACTIONS_STICKY = 'sticky bottom-0 z-10 border-t border-border bg-card py-3 pe-14 lg:pe-0'; // bg-card = the step card's own surface (no band when it sticks)

export function RecruiterClient({ projectId, orgId, showTopBar = true, onExit, inWindow = false, onFinish, onKeyState, onLeaveAttempt, resume = false }: RecruiterClientProps) {
  // story 5161 (AC4) — read ONCE at mount (a lazy state initialiser): the snapshot a hire left before it handed over to the app
  const [resumed] = useState(() => (resume ? loadRecruitResume(projectId) : null));
  const flatHref = useFlatHref(); // story #4231 4차 B — 옛 자원 경로(flat 목적지)에 프로젝트
  // story #4017(PO 확定 2026-09-17) — 아래 「완료」 CTA(/chats)를 목적지 모듈로.
  const chatsHref = useChatsHref();
  // S25(ae844d74): 카탈로그·recruit이 소비할 활성 UI locale — locale-switcher가 쿠키 전환 후 풀
  // 리로드하므로 마운트 시점 값이면 충분(별도 리스너 불필요).
  const locale = useLocale();
  const t = useTranslations('recruiter');
  const tc = useTranslations('common');
  const tAgents = useTranslations('agents');
  // story d82c1092: 스코프 step(§3③) 카피는 AddAgentForm에서 그대로 하베스트(신규 토큰 0).
  const tSettings = useTranslations('settings');
  // 오르테가 라이브 스모크 적출(2026-07-06): railXxx/railStageHosted 키는 connect-step이 원래
  // 정의한 'onboarding' 네임스페이스에 있는데 STEP4가 이걸 'agents'(tAgents)로 조회해 전부
  // MISSING_MESSAGE였음 — S4 merge(#1900) 때부터의 잠재 버그. story #2407로 railXxx/railStage
  // 계열 조회는 useVerificationRail hook이 내부로 흡수했다(hook 쪽 t는 verify-rail.tsx 소유) —
  // 다만 story #2410 ③-1이 connect-step과 «같은 키»를 그대로 재사용하는 verifiedBanner를
  // 다시 필요로 해 이 바인딩을 되살린다(그 키도 'onboarding' 네임스페이스 소유).
  const tOnboarding = useTranslations('onboarding');
  const [step, setStep] = useState<Step>(resumed?.step ?? 1);

  // STEP 1 — role catalog (+ equip-skip: "역할 없이(키만)")
  const [roleTemplates, setRoleTemplates] = useState<RoleTemplateSummary[] | null>(null);
  const [roleError, setRoleError] = useState(false);
  const [selectedRoleSlug, setSelectedRoleSlug] = useState<string | null>(resumed?.selectedRoleSlug ?? null);
  const [roleQuery, setRoleQuery] = useState('');
  const [equipSkip, setEquipSkip] = useState(resumed?.equipSkip ?? false);

  const fetchRoleTemplates = useCallback(async () => {
    setRoleError(false);
    try {
      // S25(ae844d74): 활성 UI locale 전달 → BE(S24)가 카드 name/description을 locale별로 반환.
      const res = await fetchWithAuth(`/api/role-templates?locale=${locale}`);
      if (!res.ok) { setRoleError(true); return; }
      const json = (await res.json()) as { data?: RoleTemplateSummary[] };
      setRoleTemplates(json.data ?? []);
    } catch {
      setRoleError(true);
    }
  }, [locale]);

  useEffect(() => { void fetchRoleTemplates(); }, [fetchRoleTemplates]);

  const selectedRole = roleTemplates?.find((r) => r.slug === selectedRoleSlug) ?? null;
  // 선생님 피드백(2026-07-07): 이전엔 이 제안값을 newAgentName에 실제로 채워 넣어 "이미 입력된 값"처럼
  // 보였음(혼동) — 이제는 placeholder로만 노출하고, 제출 시 입력이 비어있으면 이 값으로 폴백한다.
  const suggestedAgentName = selectedRole ? t('agentNameAutoFill', { role: selectedRole.name }) : '';
  const roleGroups = useMemo(
    () => groupAndFilterRoleTemplates(roleTemplates ?? [], roleQuery),
    [roleTemplates, roleQuery],
  );
  // story 5161 (AC2): the window shows ONE division's cards at a time (search + a chip per division), not dozens of cards at once
  const [roleDivision, setRoleDivision] = useState<string | null>(null);
  const roleDivisions = useMemo(() => groupAndFilterRoleTemplates(roleTemplates ?? [], '').map((g) => g.label), [roleTemplates]);
  const shownRoleGroups = inWindow ? narrowRoleGroups(roleGroups, roleDivision) : roleGroups;

  // STEP 2 — 스코프(story d82c1092 · AddAgentForm scope UI 하베스트). default=현 프로젝트
  // pre-select(least surprise·기존 recruiter 단일-프로젝트 동작 보존).
  const [scopeMode, setScopeMode] = useState<'org' | 'projects'>(resumed?.scopeMode ?? 'projects');
  const [scopeProjectIds, setScopeProjectIds] = useState<string[]>(resumed?.scopeProjectIds ?? [projectId]);
  const [orgProjects, setOrgProjects] = useState<{ id: string; name: string }[] | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await fetchWithAuth('/api/projects');
      if (!res.ok) return;
      const json = (await res.json()) as { data?: { id: string; name: string }[] };
      setOrgProjects((json.data ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)));
    })();
  }, []);

  const toggleScopeProject = (id: string) =>
    setScopeProjectIds((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));

  // equip-skip 전용("역할 없이(키만)" — AddAgentForm 2-phase 결과 UX 그대로 흡수).
  const [equipName, setEquipName] = useState('');
  const [equipRole, setEquipRole] = useState<'member' | 'admin'>('member');
  const [equipCreating, setEquipCreating] = useState(false);
  const [equipError, setEquipError] = useState<string | null>(null);
  const [equipLimit, setEquipLimit] = useState<AgentLimit | null>(null); // story 4680: POST /api/agents said «the plan's agent limit» (402) — its own banner, not «다시 시도»
  const [equipResult, setEquipResult] = useState<{
    name: string;
    mcp_config: McpConfigBundle | null;
    api_key: string | null;
  } | null>(null);
  const [equipMcpCopied, setEquipMcpCopied] = useState(false);
  const [equipMcpCopyFailed, setEquipMcpCopyFailed] = useState(false);
  // story #2433(B) — OrgAgentCreate(POST /api/agents) 스키마엔 runtime_type이 없어(recruit 경로와
  // 달리 생성 호출 하나로 못 묶는다) 생성 직후 PATCH /api/team-members/{id}(관리화면이 쓰는 것과
  // 같은 경로)로 반영한다. 이 PATCH가 실패해도 키·MCP config는 이미 유효하므로 결과 화면 자체는
  // 막지 않되, "반쪽으로 끝났다"를 숨기지 않고 알린다.
  const [equipRuntimeSaveWarning, setEquipRuntimeSaveWarning] = useState(false);

  const handleEquipCreate = async () => {
    const name = equipName.trim();
    if (!name) { setEquipError(t('agentNameRequired')); return; }
    if (scopeMode === 'projects' && scopeProjectIds.length === 0) return;
    setEquipCreating(true);
    setEquipError(null);
    setEquipLimit(null);
    setEquipRuntimeSaveWarning(false);
    try {
      const res = await fetch('/api/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          role: equipRole,
          scope_mode: scopeMode,
          project_ids: scopeMode === 'projects' ? scopeProjectIds : [],
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          data?: { id?: string; mcp_config?: McpConfigBundle | null; api_key?: string | null };
        };
        const agentId = json.data?.id;
        if (agentId) {
          try {
            const runtimeRes = await fetch(`/api/team-members/${agentId}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ runtime_type: runtime }),
            });
            if (!runtimeRes.ok) setEquipRuntimeSaveWarning(true);
          } catch {
            setEquipRuntimeSaveWarning(true);
          }
        } else {
          setEquipRuntimeSaveWarning(true);
        }
        setEquipResult({
          name,
          mcp_config: json.data?.mcp_config ?? null,
          api_key: json.data?.api_key ?? null,
        });
        setStep(3);
      } else {
        // story #2485 — backend create_org_agent()는 generic HTTP상태 코드만 낸다
        // (진짜 비즈니스 code 없음, 그라운딩 확認) — raw 서버 message 노출 대신 고정 문구.
        // story 4680 (Yuna §N): the plan's agent limit (402 · resource agent) → its banner (what was typed stays); every other failure keeps the fixed line
        const failBody: unknown = await res.json().catch(() => null);
        const limitHit = agentLimitOf(res.status, failBody);
        if (limitHit) setEquipLimit(limitHit);
        else setEquipError(t('recruitFailed'));
      }
    } catch {
      setEquipError(t('recruitFailed'));
    } finally {
      setEquipCreating(false);
    }
  };

  const handleCopyEquipMcp = async () => {
    if (!equipResult?.mcp_config) return;
    const result = await copyTextSafely(buildMcpConfigText(equipResult.mcp_config, runtime));
    if (!result.ok) {
      setEquipMcpCopyFailed(true);
      setTimeout(() => setEquipMcpCopyFailed(false), 3000);
      return;
    }
    setEquipMcpCopyFailed(false);
    setEquipMcpCopied(true);
    setKeyKept(true);
    setTimeout(() => setEquipMcpCopied(false), 2000);
  };

  // STEP 3(Full 경로) — runtime + agent(G1). equip-skip은 이 스텝을 건너뛰고 STEP2 이후 바로 생성한다.
  const [runtime, setRuntime] = useState<string>(resumed?.runtime ?? 'claude-code');
  // E-RECRUIT S6: BE `GET /api/v2/runtime-capabilities`(agent_runtime.py 레지스트리 노출) 동적 소비.
  // 404(엔드포인트 아직 미배포·디디 미착지)는 "에러"가 아니라 "기능 아직 없음" — 조용히 S4 당시
  // 폴백(Claude Code만 활성)으로 graceful degrade하고 에러 배너를 띄우지 않는다(과장된 고장 인상 방지).
  // 그 외 실패(500·네트워크 예외 — 엔드포인트가 실제로 배포된 후에나 발생 가능)는 핸드오프 §3-4의
  // 명시적 에러 UI(재시도+최소 claude-code 폴백 안내)로 — "정직"하게 안 됨을 알린다.
  const [runtimeCapabilities, setRuntimeCapabilities] = useState<RuntimeCapabilityItem[] | null>(null);
  const [runtimeCapabilitiesError, setRuntimeCapabilitiesError] = useState(false);

  const fetchRuntimeCapabilities = useCallback(async () => {
    setRuntimeCapabilitiesError(false);
    try {
      const res = await fetchWithAuth('/api/runtime-capabilities');
      if (!res.ok) {
        setRuntimeCapabilities(RUNTIME_CAPABILITIES_FALLBACK);
        if (res.status !== 404) setRuntimeCapabilitiesError(true);
        return;
      }
      const json = (await res.json()) as { data?: RuntimeCapabilityItem[] };
      setRuntimeCapabilities(json.data?.length ? json.data : RUNTIME_CAPABILITIES_FALLBACK);
    } catch {
      setRuntimeCapabilities(RUNTIME_CAPABILITIES_FALLBACK);
      setRuntimeCapabilitiesError(true);
    }
  }, []);

  useEffect(() => { void fetchRuntimeCapabilities(); }, [fetchRuntimeCapabilities]);

  const { supported: supportedRuntimes, comingSoon: comingSoonRuntimes } = useMemo(
    () => splitRuntimeCapabilities(runtimeCapabilities ?? []),
    [runtimeCapabilities],
  );

  // story 5ea9bafe(P2): generic connector 슬롯이 named 9런타임 사이(알파벳순 3번째)에 끼어 있으면
  // 특정 런타임으로 오인하기 쉽다는 유나 UX 지적 — **렌더 순서만** 마지막으로 미룬다(데이터 계약인
  // `splitRuntimeCapabilities` 자체는 안 건드림 — 그 순서를 핀 고정하는 회귀가드 테스트가 있다).
  const displayedSupportedRuntimes = useMemo(
    () => [...supportedRuntimes].sort((a, b) => Number(a.slug === 'connector') - Number(b.slug === 'connector')),
    [supportedRuntimes],
  );

  // story 4680 (UX-1 · D2): inside the desktop app the page reads its bridge (D1 · lib/desktop-app.ts) — the runtimes the app
  // found on this computer; in a browser there is none and the picker is as it was. story 4691: the app's list can arrive AFTER the
  // page loaded (detection takes seconds) — `subscribeDesktopApp` re-reads it when the app says it changed (an older app: no-op).
  const bridge = useSyncExternalStore<SprintableDesktop | undefined>(subscribeDesktopApp, desktopApp, () => undefined);
  const foundHere = useMemo(
    () => foundRuntimes(bridge?.runtimes ?? [], supportedRuntimes),
    [bridge, supportedRuntimes],
  );
  const foundSlugs = useMemo(() => new Set(foundHere.map((f) => f.cap.slug)), [foundHere]);
  // the default is the first the app found (bridge order · PO Q-d) — once, when the list is known; a person's pick after that stands
  const foundDefaultApplied = useRef(false);
  // story 4691: a runtime a PERSON clicked stands — a list that arrives later never replaces it with the found default
  const runtimePickedByPerson = useRef(false);
  const chooseRuntime = useCallback((slug: string) => { runtimePickedByPerson.current = true; rememberRuntime(slug); setRuntime(slug); }, []);

  // 로드된 목록에 현재 선택값이 없으면(예: 기본값 'claude-code'가 이 org enviro서 미지원) 첫 지원
  // 런타임으로 보정 — recruit() 400 방지.
  useEffect(() => {
    if (!foundDefaultApplied.current && foundHere.length) {
      foundDefaultApplied.current = true;
      if (!runtimePickedByPerson.current) {
        // story 4973: the tool last chosen on this computer, when the app still finds it — else the first found (as before)
        const last = readLastRuntime();
        const want = (last && foundHere.find((f) => f.cap.slug === last)?.cap.slug) || foundHere[0]!.cap.slug;
        if (want !== runtime) { setRuntime(want); return; }
      }
    }
    const next = pickDefaultRuntime(supportedRuntimes, runtime);
    if (next !== runtime) setRuntime(next);
  }, [supportedRuntimes, runtime, foundHere]);

  // story 0dfa1d79: generic connector 슬롯은 named 9런타임 승격 後 "커스텀/미지원 런타임용 BYO
  // escape hatch"로 재정의 — BE display_name("Connector")을 그대로 안 쓰고 명확한 라벨로 오버라이드.
  const runtimeDisplayName = (rc: RuntimeCapabilityItem) =>
    rc.slug === 'connector' ? t('runtimeCustomOtherLabel') : rc.display_name;

  // story 5ea9bafe: STEP4 오리엔팅 헤더·전달 카피·STEP5 intro에서 공용으로 쓰는 현재 선택 런타임의
  // 표시명(못 찾으면 slug 그대로 — 로딩 중 등 방어).
  // the cards of what the app found on this computer (the runtime step and — story 4973 — the one screen use the same ones)
  const renderFoundCards = () => (
    <div className="grid grid-cols-3 gap-2">
      {foundHere.map(({ found, cap }, i) => {
        const sel = runtime === cap.slug;
        return (
          <Button
            key={cap.slug}
            type="button"
            variant="outline"
            onClick={() => chooseRuntime(cap.slug)}
            aria-label={t('foundHereCardAria', { n: i + 1, label: runtimeDisplayName(cap) })}
            aria-pressed={sel}
            data-testid={`recruiter-found-${found.runtime}`}
            className={cn(
              'relative h-auto min-w-0 flex-col items-start gap-1 whitespace-normal rounded-xl p-2.5 text-left',
              sel ? 'border-ds-action ring-1 ring-ds-line-control' : 'hover:border-ds-line-control',
            )}
          >
            {sel && <Check className="absolute right-2 top-2 size-ds-icon-sm text-primary" aria-hidden />}
            <span className="text-xs font-bold text-foreground">{runtimeDisplayName(cap)}</span>
            <span className="text-micro text-muted-foreground">{t('foundHereVersion', { version: found.version })}</span>
            <span className="w-full truncate font-mono text-micro text-muted-foreground" title={found.executable}>{found.executable}</span>
          </Button>
        );
      })}
    </div>
  );

  // story 4973 (PO 11-16: the card row sat at the END of the role list, so the first screen showed only the pinned [이 컴퓨터에서 시작] and a person pressed it → Claude Code): the one
  // screen's choice lives IN the pinned start bundle, one small row right above the button — name + version as a chip, nothing else (the path stays as the title). It is on the first
  // screen without a scroll, however many roles the list has. The same pick handler (chooseRuntime) as the runtime step's cards.
  const renderFoundChips = () => (
    <div className="flex flex-wrap gap-2" role="group" aria-label={t('foundHereTitle')}>
      {foundHere.map(({ found, cap }, i) => {
        const sel = runtime === cap.slug;
        return (
          <Button
            key={cap.slug}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => chooseRuntime(cap.slug)}
            aria-label={t('foundHereCardAria', { n: i + 1, label: runtimeDisplayName(cap) })}
            aria-pressed={sel}
            title={found.executable}
            data-testid={`recruiter-found-${found.runtime}`}
            className={cn('h-auto min-w-0 gap-1.5 rounded-lg px-2.5 py-1.5', sel ? 'border-ds-action ring-1 ring-ds-line-control' : 'hover:border-ds-line-control')}
          >
            {sel && <Check className="size-ds-icon-sm text-primary" aria-hidden />}
            <span className="text-xs font-bold text-foreground">{runtimeDisplayName(cap)}</span>
            <span className="text-micro text-muted-foreground">{t('foundHereVersion', { version: found.version })}</span>
          </Button>
        );
      })}
    </div>
  );

  const currentCapability = runtimeCapabilities?.find((r) => r.slug === runtime);
  const currentRuntimeDisplayName = currentCapability ? runtimeDisplayName(currentCapability) : runtime;

  // story #2433(B) — equip-skip("역할 없이(키만)")도 STEP3(실행환경) 자체가 스킵돼 런타임을
  // 고를 길이 없었다(equip-skip은 STEP2 이후 바로 생성). Full 경로 STEP3의 런타임 그리드를
  // 공유 렌더러로 추출해 equip-skip 폼에도 배치한다 — 그리드 마크업 중복 방지.
  const renderRuntimePicker = () => (
    <div className="space-y-2">
      <p className="text-sm font-semibold text-foreground">{t('runtimeQuestion')}</p>
      {!runtimeCapabilities ? (
        <div className="space-y-1">
          <p className="text-micro font-semibold uppercase tracking-wide text-muted-foreground">{t('runtimeSupportedLabel')}</p>
          <div className="grid grid-cols-3 gap-2">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}
          </div>
        </div>
      ) : runtimeCapabilitiesError ? (
        <Banner tone="failed" action={<DsButton variant="secondary" onClick={() => void fetchRuntimeCapabilities()}>{t('retry')}</DsButton>}>
          <p className="m-0 font-medium">{t('runtimeLoadError')}</p>
          <p className="m-0 text-ds-small text-ds-ink-2">{t('runtimeLoadErrorNote')}</p>
        </Banner>
      ) : (
        <>
          {/* story 4680 (D2 · Yuna G-1): inside the app, what it found on this computer comes first and is the default; nothing found →
              the list as before with one line and the way to install (the app's setup ① card) */}
          {bridge && foundHere.length > 0 ? (
            <div className="space-y-1" data-testid="recruiter-found-here">
              <p className="text-micro font-semibold uppercase tracking-wide text-muted-foreground">
                {t('foundHereTitle')}<span className="ml-1 normal-case tracking-normal" data-testid="recruiter-found-here-device">· {bridge.device.name}</span>
              </p>
              {renderFoundCards()}
            </div>
          ) : null}
          {bridge && foundHere.length === 0 ? (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground" data-testid="recruiter-found-none">
              <Info className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
              <span>
                {t('foundHereNone')}{' '}
                <a href={appSetupLink(null)} className="font-medium text-primary hover:underline" data-testid="recruiter-found-install">{t('foundHereInstall')}</a>
              </span>
            </p>
          ) : null}
          <div className="space-y-1">
            <p className="text-micro font-semibold uppercase tracking-wide text-muted-foreground">{t('runtimeSupportedLabel')}</p>
            <div className="grid grid-cols-3 gap-2">
              {displayedSupportedRuntimes.filter((rc) => !foundSlugs.has(rc.slug)).map((rc) => {
                const sel = runtime === rc.slug;
                return (
                  <button
                    key={rc.slug}
                    type="button"
                    onClick={() => chooseRuntime(rc.slug)}
                    className={cn(
                      'relative flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-colors',
                      sel ? 'border-ds-action ring-1 ring-ds-line-control' : 'border-border hover:border-ds-line-control',
                    )}
                  >
                    {sel && <Check className="absolute right-2 top-2 size-ds-icon-sm text-primary" aria-hidden />}
                    <span className={cn(
                      'flex h-6 w-6 items-center justify-center rounded-md bg-muted text-xs font-bold text-muted-foreground',
                      sel && 'bg-ds-action-soft text-primary',
                    )}>
                      {rc.icon ?? firstGraphemes(runtimeDisplayName(rc), 1).toUpperCase()}
                    </span>
                    <span className="text-xs font-bold text-foreground">{runtimeDisplayName(rc)}</span>
                    {rc.tier === 'experimental' && <Badge variant="info" className="text-micro">{t('runtimeExperimental')}</Badge>}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="space-y-1">
            <p className="text-micro font-semibold uppercase tracking-wide text-muted-foreground">{t('runtimeComingSoonLabel')}</p>
            <div className="grid grid-cols-3 gap-2">
              {comingSoonRuntimes.map((rc) => (
                <button key={rc.slug} type="button" disabled className="flex cursor-not-allowed flex-col items-start gap-1 rounded-xl border border-border bg-ds-surface-sunk p-2.5 text-left opacity-55">
                  <span className="flex h-6 w-6 items-center justify-center rounded-md bg-muted text-xs font-bold text-muted-foreground">
                    {rc.icon ?? firstGraphemes(runtimeDisplayName(rc), 1).toUpperCase()}
                  </span>
                  <span className="text-xs font-bold text-foreground">{runtimeDisplayName(rc)}</span>
                  <Badge variant="chip" className="text-micro">{t('runtimeComingSoonBadge')}</Badge>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
        {t('runtimeGuide')}
      </p>
      {runtime === 'connector' && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
          {t('runtimeCustomOtherGuide')}
        </p>
      )}
    </div>
  );

  // story #2377 §2(규격 A) — 「깨우기」 축. MCP 연결(①)과 지침 전달(③)만으로는 «어떤 런타임도»
  // 안 깨어난다(유나양 규격 §0, 실측 5/5) — 그 사이에 빠져 있던 ②를 명시한다.
  const wakeInfo = resolveRuntimeWakeInfo(runtime);
  // story #2377 v1.3 §1.5/④(PO+유나 2026-08-05 정정) — ①이 "실제로 도착했다"는 확認 등급.
  // 'confirmed'만 success 색 — 그 외(config-verified·unmeasured)는 전부 neutral(모름, 경고색
  // 아님). 호스트 자기신고나 "config 저장 성공"만으로 success를 켜지 않는다(A-3 거짓성공의
  // 화면판 방지).
  const connectConfirm = resolveConnectConfirm(runtime);

  const [agentMode, setAgentMode] = useState<'new' | 'existing'>('new');
  const [newAgentName, setNewAgentName] = useState('');
  const [existingAgents, setExistingAgents] = useState<{ id: string; name: string }[] | null>(null);
  const [selectedExistingAgentId, setSelectedExistingAgentId] = useState('');
  // story #2667(2026-08-15, 선생님 실환 제보) — 기존 에이전트에 역할 장착(recruit)은 그 에이전트가
  // 이미 가진 활성 키를 여전히 rotate한다(생성 시점 키 발급을 그대로 두는 게 맞는 경로 — equip-skip
  // 으로 만들어졌을 수 있어 그 키를 사용자가 이미 배선했을 가능성이 있다). PO ⓒ: 이 경로는 없애지
  // 않고 대신 명시 고지+확認으로 막는다. 같은 에이전트를 다시 고르면 재확認(경솔한 1회성 방지).
  const [existingKeyRotateWarning, setExistingKeyRotateWarning] = useState<{ agentId: string; agentName: string; startAfter?: 'app' | 'link' } | null>(null);
  // story 4710: inside the app the recruiter is ONE screen («직무») whose hero hires and starts — no key is drawn. [다른 곳에서 돌고 있는
  // 에이전트로 연결하기] (`elsewhere`) is the way to the screens as before (a runtime the app cannot start · a key to hold). `scopeOpen`: the
  // access line's [바꾸기] opens today's scope choices in place. `hired`: the hire went through but the start did not — a retry starts, never hires again.
  const [elsewhere, setElsewhere] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [hired, setHired] = useState<{ agentId: string; name: string } | null>(resumed?.hired ?? null);
  // the hero's agent is made before the recruit call; when the recruit fails the next press hires THAT agent (same name · same scope), never a second one
  const heroCreated = useRef<{ sig: string; id: string } | null>(null);
  const [recruiting, setRecruiting] = useState(false);
  const [recruitError, setRecruitError] = useState<string | null>(null);
  const [recruitLimit, setRecruitLimit] = useState<AgentLimit | null>(null); // story 4680: the same in the full recruit road
  const [activeAgentName, setActiveAgentName] = useState('');

  useEffect(() => {
    if (existingAgents !== null) return;
    void (async () => {
      try {
        // 까심 QA RC HIGH③: project_id 없이 부르면 org 전체(타 프로젝트 포함) 에이전트가 새 — 이 채용
        // 흐름은 현재 프로젝트 스코프라 새로 만들기(scope_mode=projects)와 동일하게 project_id 로 스코프.
        const res = await fetchWithAuth(`/api/team-members?project_id=${projectId}&type=agent`);
        if (!res.ok) return;
        const json = (await res.json()) as { data?: Array<{ id: string; name: string; type: string; runtime_type?: string | null }> };
        // story #3994 — 「시스템 발행」에 채용 역할을 붙이는 것 자체가 의미 없다(연결
        // 대상이 아닌 내부 멤버) — 고르는 자리에서 제외.
        setExistingAgents(
          (json.data ?? [])
            .filter((m) => m.type === 'agent' && !isSystemPublisher(m.runtime_type))
            .map((m) => ({ id: m.id, name: m.name })),
        );
      } catch {
        setExistingAgents([]);
      }
    })();
  }, [existingAgents, projectId]);

  // story 4693 (UX-1 · D4): inside the app, what the project's folder on this computer says — a CLAUDE.md / AGENTS.md in it (the app looks at two
  // names, never at a file's content) and which of this project's agents already work in it. Asked once the project's agents are known (the
  // answer is the intersection with them). A browser · an older app · no folder kept → null, and the page is exactly as it was.
  const folderSays = useFolderTraces(bridge?.folderTraces, { projectId }, existingAgents ? existingAgents.map((a) => a.id) : null);
  // the file is picked among the runtimes the app found AND this organization supports (foundHere, bridge order) — a first match this org cannot hire falls through to the next file
  const folderTrace = folderSays ? pickFolderTrace(folderSays.traces, foundHere.map((f) => f.found)) : undefined;
  const folderTraceCap = folderTrace ? foundHere.find((f) => f.found.runtime === folderTrace.runtime)?.cap : undefined;
  const folderAgents = folderSays ? folderSays.agents.flatMap((id) => { const a = existingAgents?.find((x) => x.id === id); return a ? [a] : []; }) : [];
  // [이 폴더의 에이전트로 채용]: the «역할 없이(키만)» way, at its second step, with that file's runtime already chosen — no role to pick
  const recruitFromFolder = () => {
    if (!folderTraceCap) return;
    chooseRuntime(folderTraceCap.slug);
    setEquipSkip(true);
    setSelectedRoleSlug(null);
    setStep(2);
  };

  // STEP 3 — bundle result
  const [recruitResult, setRecruitResult] = useState<RecruitResponse | null>(null);
  const [copiedGuide, setCopiedGuide] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  // story 5161: the key-bearing file was copied OR downloaded at least once for THIS key (the «복사됨» tick above fades; this does not)
  const [keyKept, setKeyKept] = useState(false);
  const [showRotateConfirm, setShowRotateConfirm] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);

  // 2026-07-08 재발견(크럭스 recruit-output-kit-redesign-crux §0이 지목한 "리터럴 코드 지점" —
  // #1967은 사후 재발급 엔드포인트(_connection_artifact)만 고치고 이 채용 위저드는 안 건드렸다):
  // 다운로드/표시 파일명은 런타임별 리터럴(prompt_file — CLAUDE.md/AGENTS.md/GEMINI.md)을 쓰면
  // 유저가 그 파일을 프로젝트 루트에 저장할 때 실제 정체성 파일을 덮어쓴다. resolveKitFilename()이
  // 항상 KIT_FILENAME(런타임 무관 단일 상수)을 반환 — 회귀가드 테스트 대상(아래 함수 정의 참고).
  const guideFilename = resolveKitFilename(runtime, runtimeCapabilities);

  // story 5ea9bafe(P1-b): 전달 카피에서 "이 런타임의 기존 지침파일 컨벤션은 X(그대로 둔다)"를
  // 설명할 때만 참조 — 다운로드 파일명 용도 아님(그건 별도 fix #1974, KIT_FILENAME).
  const runtimePromptFileConvention = runtimeCapabilities?.find((r) => r.slug === runtime)?.prompt_file
    ?? RUNTIME_GUIDE_FILENAME_FALLBACK[runtime] ?? 'CLAUDE.md';

  const handleRecruit = async (confirmedExistingAgentId?: string, startAfter?: 'app' | 'link') => {
    if (!selectedRoleSlug) return;
    setRecruiting(true);
    setRecruitError(null);
    setRecruitLimit(null);
    try {
      let agentId: string;
      let agentName: string;
      if (agentMode === 'new') {
        // 빈 입력 = placeholder(제안값) 그대로 수락 — "가볍고 빠르게"(PO crux①) 유지.
        const name = newAgentName.trim() || suggestedAgentName;
        if (!name) { setRecruitError(t('agentNameRequired')); setRecruiting(false); return; }
        // story d82c1092: 하드코딩(scope_mode:'projects', project_ids:[projectId]) 제거 —
        // STEP2 스코프 값을 그대로 배선(org-scope 생성 능력 복원).
        // story #2667: defer_key_issuance — 이 흐름은 create 직후 바로 recruit을 부르므로(아래),
        // create가 키를 먼저 발급하면 recruit의 rotate가 그 키를 무고지로 죽인다(create 응답의
        // 키는 여기서 애초에 읽지도 않는다 — 화면에 노출된 적 없는 키가 조용히 사라지는 게 실사고
        // 원인). recruit이 유일한 발급처가 되게 한다.
        const sig = JSON.stringify([name, scopeMode, scopeMode === 'projects' ? scopeProjectIds : []]);
        if (startAfter && heroCreated.current?.sig === sig) {
          agentId = heroCreated.current.id; // story 4710: the hero's earlier recruit failed after the agent was made — hire that one
          agentName = name;
        } else {
          const createRes = await fetch('/api/agents', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name,
              scope_mode: scopeMode,
              project_ids: scopeMode === 'projects' ? scopeProjectIds : [],
              defer_key_issuance: true,
            }),
          });
          const createJson = (await createRes.json().catch(() => null)) as { data?: { id: string } } | null;
          // story 4680 (Yuna §N): the plan's agent limit (402 · resource agent) → its banner (the finally below frees the button); anything else as before
          const limitHit = createRes.ok ? null : agentLimitOf(createRes.status, createJson);
          if (limitHit) { setRecruitLimit(limitHit); return; }
          if (!createRes.ok || !createJson?.data?.id) throw new Error(t('recruitFailed'));
          agentId = createJson.data.id;
          agentName = name;
          if (startAfter) heroCreated.current = { sig, id: agentId };
        }
      } else {
        if (!selectedExistingAgentId) { setRecruitError(t('agentSelectRequired')); setRecruiting(false); return; }
        agentId = selectedExistingAgentId;
        agentName = existingAgents?.find((a) => a.id === agentId)?.name ?? '';

        // story #2667 ⓒ — 기존 에이전트는 create 시점에 이미 키가 나갔을 수 있다(equip-skip류).
        // recruit이 그 키를 rotate하기 直前에, 아직 이 에이전트에 대해 확認 안 받았으면 먼저
        // 활성 키 존재 여부를 실측(handleRotateConfirmed와 같은 조회)하고 경고 다이얼로그로 막는다.
        // confirmedExistingAgentId를 state가 아니라 파라미터로 받는 이유: 확認 버튼이
        // setState 직후 같은 틱에서 handleRecruit()을 다시 부르면 React state는 아직 리렌더
        // 전이라 옛 값을 읽는다(고전적 stale closure) — 그 값을 그대로 여기 넘겨 우회한다.
        //
        // PO R1(2026-08-15) — fail-closed로 정정: 조회 자체가 실패하면(네트워크·5xx) 활성 키
        // 유무를 모르는 것이지 "없다"가 아니다. 모르면 있다고 가정하고 경고를 띄운다(무고지
        // 무효화를 막는 게 이 게이트의 존재 이유 — 조회 실패로 조용히 원안대로 새는 건 이 스토리가
        // 고치려던 바로 그 증상의 재발).
        if (confirmedExistingAgentId !== agentId) {
          let hasActiveKeyOrUnknown = true;
          try {
            const listRes = await fetch(`/api/agents/${agentId}/api-keys`);
            const listJson = (await listRes.json().catch(() => null)) as { data?: Array<{ revoked_at: string | null }> } | null;
            if (listRes.ok && listJson?.data) {
              hasActiveKeyOrUnknown = listJson.data.some((k) => !k.revoked_at);
            }
            // listRes.ok=false 또는 data 없음 → hasActiveKeyOrUnknown은 true(fail-closed)로 유지.
          } catch {
            // 네트워크 예외도 동일하게 fail-closed(true) 유지.
          }
          if (hasActiveKeyOrUnknown) {
            setExistingKeyRotateWarning({ agentId, agentName, startAfter });
            setRecruiting(false);
            return;
          }
        }
      }

      // S25(ae844d74): 활성 UI locale 전달 → BE(S24)가 role_behaviors_i18n에서 해당 locale kit 합성.
      const recruitRes = await fetch(`/api/agents/${agentId}/recruit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // story 4710 (Kadir 5123 · key lens): the hero path hires WITHOUT a key — the app takes the agent over and the setup exchange makes the
        // one key it needs (`_rotate_existing_agent` + the exchange's new key), so the browser never receives a key nobody uses. The screens
        // as before (`startAfter` unset) keep the default and show the key once.
        body: JSON.stringify({ role_template_slug: selectedRoleSlug, runtime, locale, ...(startAfter ? { issue_key: false } : {}) }),
      });
      const recruitJson = (await recruitRes.json().catch(() => null)) as { data?: RecruitResponse } | null;
      if (!recruitRes.ok || !recruitJson?.data) throw new Error(t('recruitFailed'));

      // story 4710: the hero path hires and starts — the key the recruit answer carries is never put in state, never drawn (the app takes the
      // agent over and issues its own; the key shown here would be erased anyway · backend desktop_setup.py)
      if (startAfter) {
        heroCreated.current = null;
        await launchStart(recruitJson.data.agent_id, startAfter, agentName);
        return;
      }
      setRecruitResult(recruitJson.data);
      setActiveAgentName(agentName);
      setCopiedGuide(false);
      setCopiedMcp(false);
      setKeyKept(false);
      setStep(4);
    } catch (err) {
      setRecruitError(startAfter ? t('hireFailedHero') : err instanceof Error ? err.message : t('recruitFailed'));
    } finally {
      setRecruiting(false);
    }
  };

  const handleRotateConfirmed = async () => {
    setKeyKept(false); // from the press on: the key being made is not yet in anyone's hands (a window closed meanwhile asks first)
    if (!recruitResult) return;
    setRotating(true);
    setRotateError(null);
    try {
      const listRes = await fetch(`/api/agents/${recruitResult.agent_id}/api-keys`);
      const listJson = (await listRes.json().catch(() => null)) as { data?: Array<{ id: string; revoked_at: string | null }> } | null;
      const active = listJson?.data?.find((k) => !k.revoked_at);
      if (!listRes.ok || !active) throw new Error(t('rotateFailed'));

      const rotateRes = await fetch('/api/api-keys/rotate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key_id: active.id }),
      });
      const rotateJson = (await rotateRes.json().catch(() => null)) as { data?: { api_key?: string } } | null;
      const newKey = rotateJson?.data?.api_key;
      if (!rotateRes.ok || !newKey) throw new Error(t('rotateFailed'));

      // 까심 QA RC HIGH①: 두 transport 키 위치 다 처리 실패 시(null) 조용히 stale 화면을 두지 말고 에러로.
      const splicedConfig = spliceApiKey(recruitResult.mcp_config, newKey);
      if (!splicedConfig) throw new Error(t('rotateFailed'));

      setRecruitResult({ ...recruitResult, api_key: newKey, mcp_config: splicedConfig });
      setCopiedMcp(false);
      setKeyKept(false); // a new key: the old copy is void
      setShowRotateConfirm(false);
    } catch (err) {
      setRotateError(err instanceof Error ? err.message : t('rotateFailed'));
    } finally {
      setRotating(false);
    }
  };

  // STEP 4/5 — verify rail. story #2407: 상태파생·폴링·핸들러는 verify-rail.tsx의
  // useVerificationRail로 이동(connect-step.tsx와 각자 재구현하던 자리 — #2404의 steps/rail
  // 필드명 버그가 두 곳에 동시에 있었던 이유). configCopiedDone=true 항상 — 번들 다운로드=STEP3
  // 완주로 이미 완료(기존 판단 그대로, 이유는 hook 쪽 주석 참고).
  //
  // ⚠️②-3/②-4 두 지점은 이 통합으로 recruiter 쪽 동작이 바뀐다(#2407 조사에서 무근거
  // 비대칭으로 판정 — connect-step의 더 정확한 쪽으로 통일):
  //   railStageLabel — 예전엔 http만 라벨 표시·stdio는 빈 문자열. 이제 stdio도 "로컬 · 6단계" 표시.
  //   showVerifyExamplePrompt — 예전엔 transport 무관 항상 노출. 이제 connect-step과 동일하게
  //     http에서만(heartbeat=tool호출이 verify 메커니즘 자체인 쪽에만 인과적으로 맞는 안내라서).
  const rail = useVerificationRail({
    agentId: recruitResult?.agent_id ?? null,
    transport: recruitResult?.default_transport ?? null,
    enabled: step === 5 && Boolean(recruitResult),
    configCopiedDone: true,
  });
  const { displaySteps, verified, verifying, awaitingVerification, timedOut } = rail;
  const handleCopyVerifyPrompt = rail.handleCopyVerifyPrompt;

  // story(2026-08-02, 채용 흐름 텔레메트리 부재) — connect-step.tsx는 config_copied·
  // verify_started·abandoned_explicit 셋을 쏘는데 이 STEP5는 onboarding-telemetry import
  // 자체가 없었다. connect-step과 같은 이름·같은 트리거 시점으로 맞추고 meta.flow로만
  // 흐름을 가른다(리딩 쪽은 아직 없음 — 이 스토리 판정문에 명시).
  const recruiterAgentId = recruitResult?.agent_id ?? null;
  const leftRef = useRef(false);

  const handleVerify = async () => {
    emitOnboardingEvent('verify_started', { agent_id: recruiterAgentId, flow: 'recruit' });
    await rail.handleVerify();
  };

  useEffect(() => {
    const onHide = () => {
      if (leftRef.current || verified || step !== 5) return;
      beaconOnboardingEvent('abandoned_explicit', { agent_id: recruiterAgentId, failure_reason: 'abandoned_explicit', flow: 'recruit' });
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [recruiterAgentId, verified, step]);

  const handleFinish = () => {
    leftRef.current = true;
    clearRecruitResume(); // story 5161: the hire is over — nothing is left to resume
    if (!verified) {
      emitOnboardingEvent('abandoned_explicit', { agent_id: recruiterAgentId, failure_reason: 'abandoned_explicit', flow: 'recruit' });
    }
  };

  // story 5161 (AC3) — the key is on the screen only on the key-bearing screens (the full road's connect step · the no-role road's result) and only until the person has copied or downloaded it.
  // The window reads this to ask once before it closes with the key still uncopied (the key is shown once and cannot be read again).
  // (a hire's key stays on the person's way back — «이전» — so it counts from the moment it is made until the hire is over)
  // (a connector runtime's hire gets no config to show, so its key is on no screen and nothing is guarded; a request still in flight counts — a window closed meanwhile would lose the key the answer brings)
  const keyShown = (Boolean(recruitResult?.api_key) && recruitResult?.mcp_config != null) || (equipSkip && Boolean(equipResult?.api_key)) || recruiting || equipCreating || rotating;
  const keyCopied = keyKept;
  useEffect(() => {
    onKeyState?.({ keyShown, keyCopied });
  }, [onKeyState, keyShown, keyCopied]);

  // story 4680 (D2): [이 컴퓨터에서 시작] inside the app — the bridge opens the app's setup page with this agent chosen (its `agent=`
  // fragment · the setup's 4565 way). `ok` → what to press next; any closed code ('ignored' · 'no_setup' · 'bad_request' — D1) →
  // one line, the app's own way back. Counted with the desktop signal the onboarding uses (3983 funnel · flow recruit).
  const [startHere, setStartHere] = useState<{ kind: 'idle' | 'busy' | 'ok' | 'failed'; code?: string }>({ kind: 'idle' });
  const handleStartHere = async () => {
    if (!bridge || !recruiterAgentId || startHere.kind === 'busy') return;
    setStartHere({ kind: 'busy' });
    emitOnboardingEvent('desktop_handoff_selected', { agent_id: recruiterAgentId, flow: 'recruit' });
    try {
      const r = await bridge.startHere({ agentId: recruiterAgentId });
      if (r.ok) { leftRef.current = true; setStartHere({ kind: 'ok' }); } else setStartHere({ kind: 'failed', code: r.code });
    } catch {
      setStartHere({ kind: 'failed' });
    }
  };

  // story 4710: the start after a hero hire. In the app the bridge opens the setup card for that agent; in a browser the app link with
  // `?agent=` does. A failure leaves `hired` set: pressing the hero again only starts (never a second hire).
  const launchStart = async (agentId: string, mode: 'app' | 'link', name: string) => {
    setHired({ agentId, name });
    emitOnboardingEvent('desktop_handoff_selected', { agent_id: agentId, flow: 'recruit' });
    if (mode === 'app' && bridge) {
      setStartHere({ kind: 'busy' });
      try {
        const r = await bridge.startHere({ agentId });
        if (r.ok) { leftRef.current = true; setStartHere({ kind: 'ok' }); } else setStartHere({ kind: 'failed', code: r.code });
      } catch {
        setStartHere({ kind: 'failed' });
      }
      return;
    }
    leftRef.current = true;
    setStartHere({ kind: 'ok' });
    // story 5161 (AC4): the page is left here — keep what was chosen so `?hire=1` brings the window back with it
    saveRecruitResume({ projectId, step, selectedRoleSlug, equipSkip, runtime, scopeMode, scopeProjectIds, hired: { agentId, name } });
    window.location.assign(appSetupLink(null, undefined, { agent: agentId }));
  };

  // story 4710: where the hero stands. Inside the app: always for a runtime the app runs (it is the one screen). In a browser: only when
  // a Mac app is connected to this account (the org's connected setups · a person who cannot read it gets today's screen).
  const [orgRemote] = useOrgRemoteControl(orgId);
  const macAppConnected = orgRemote ? connectedSetupsOf(orgRemote) >= 1 : false;
  const startMode = startHereMode(Boolean(bridge), currentCapability);
  const heroStart: 'app' | 'link' | null = startMode === 'app' ? 'app' : startMode === 'link' && macAppConnected ? 'link' : null;
  const oneScreen = heroStart === 'app' && !elsewhere && !equipSkip;
  const scopeEmpty = scopeMode === 'projects' && scopeProjectIds.length === 0;
  const pressHero = () => {
    if (!heroStart) return;
    if (hired) { void launchStart(hired.agentId, heroStart, hired.name); return; }
    void handleRecruit(undefined, heroStart);
  };
  const scopeLine = (() => {
    if (scopeMode === 'org') return t('scopeLineOrg');
    const names = scopeProjectIds.map((id) => orgProjects?.find((p) => p.id === id)?.name).filter((n): n is string => Boolean(n));
    if (names.length === 0) return ''; // the project list is still being read — the line appears with it
    if (names.length >= 2) return t('scopeLineMany', { n: names.length, projects: names.join(', ') });
    return t('scopeLine', { project: names[0]! });
  })();

  // story #4180 — Codex는 TOML(`.codex/config.toml`), 그 외 런타임은 기존 JSON(`.mcp.json`)
  // 그대로. BE mcp_config 값 자체는 무변경 — 이 화면의 재직렬화(포맷)만 runtime으로 가른다.
  const mcpConfigFilename = resolveMcpConfigFilename(runtime);
  const mcpConfigText = useMemo(
    () => (recruitResult ? buildMcpConfigText(recruitResult.mcp_config, runtime) : ''),
    [recruitResult, runtime],
  );

  // story d82c1092: equip-skip은 3단계(직무·스코프·완료)만 쓴다 — STEP3을 "완료"로 재라벨.
  const stages: { n: Step; label: string }[] = equipSkip
    ? [
        { n: 1, label: t('stepRole') },
        { n: 2, label: t('stepScope') },
        { n: 3, label: t('stepComplete') },
      ]
    : [
        { n: 1, label: t('stepRole') },
        { n: 2, label: t('stepScope') },
        { n: 3, label: t('stepRuntime') },
        { n: 4, label: t('stepBundle') },
        { n: 5, label: t('stepVerify') },
      ];

  // story 4710: the scope choices (story d82c1092 · AddAgentForm harvest) — step 2 of the screens as before, and the one screen's [바꾸기] in place
  const renderScopeChooser = () => (
      <div className="space-y-2">
        <p className="text-sm font-semibold text-foreground">{t('scopeQuestion')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {(['org', 'projects'] as const).map((mode) => {
            const selected = scopeMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => setScopeMode(mode)}
                aria-pressed={selected}
                className={cn(
                  'rounded-md border px-4 py-4 text-left transition',
                  selected ? 'border-ds-line-control bg-accent' : 'border-border bg-ds-background hover:bg-muted',
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      {mode === 'org' ? tSettings('agentScopeAllProjects') : tSettings('agentScopeSpecificProjects')}
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {mode === 'org' ? tSettings('agentScopeAllProjectsBody') : tSettings('agentScopeSpecificProjectsBody')}
                    </p>
                  </div>
                  {selected ? <CheckCircle2 className="size-ds-icon-md shrink-0 text-primary" aria-hidden /> : null}
                </div>
              </button>
            );
          })}
        </div>

        {scopeMode === 'projects' && !orgProjects ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {[0, 1].map((i) => <Skeleton key={i} className="h-14 rounded-md" />)}
          </div>
        ) : scopeMode === 'projects' ? (
          <div className="focus-inset grid max-h-56 gap-3 overflow-y-auto sm:grid-cols-2">
            {(orgProjects ?? []).map((project) => {
              const selected = scopeProjectIds.includes(project.id);
              return (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => toggleScopeProject(project.id)}
                  aria-pressed={selected}
                  className={cn(
                    'rounded-md border px-4 py-4 text-left transition',
                    selected ? 'border-ds-line-control bg-accent' : 'border-border bg-ds-background hover:bg-muted',
                  )}
                >
                  <div className="flex items-center justify-between gap-3">
                    <p className="truncate text-sm font-semibold text-foreground">{project.name}</p>
                    {selected ? <CheckCircle2 className="size-ds-icon-md shrink-0 text-primary" aria-hidden /> : null}
                  </div>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="rounded-md border border-border bg-ds-surface-sunk px-4 py-3 text-sm text-muted-foreground">
            {tSettings('agentScopeAllProjectsHint', { count: orgProjects?.length ?? 0 })}
          </div>
        )}

        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
          {t('scopeStepGuide')}
        </p>
        <p className="text-xs text-muted-foreground">{tSettings('agentSeatCaption')}</p>
      </div>
  );

  // story 4889 (W3): what the person has chosen so far — read from the state the steps already hold (nothing new is asked or saved)
  const summaryItems: { key: string; label: string; value: string | null }[] = [
    { key: 'role', label: t('stepRole'), value: equipSkip ? t('summaryNoRole') : selectedRole?.name ?? null },
    { key: 'scope', label: t('stepScope'), value: step >= 3 ? (scopeMode === 'org' ? t('summaryScopeOrg') : t('summaryScopeProjects', { count: scopeProjectIds.length })) : null },
    ...(equipSkip ? [] : [{ key: 'runtime', label: t('stepRuntime'), value: step >= 4 ? currentRuntimeDisplayName : null }]),
    { key: 'agent', label: t('summaryAgent'), value: recruitResult ? (activeAgentName || t('deployedAgentFallback')) : equipResult ? equipResult.name || null : null },
  ];

  return (
    <div className={cn('mx-auto flex w-full flex-1 flex-col gap-4', inWindow ? 'p-0' : 'p-4', oneScreen ? 'max-w-2xl' : 'max-w-5xl')} data-testid={inWindow ? 'recruiter-in-window' : undefined}
      onClickCapture={inWindow && onLeaveAttempt ? (e) => {
        if (!(keyShown && !keyKept)) return;
        const a = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
        if (!a || !pressLeavesPage({ href: a.href, target: a.target, download: a.hasAttribute('download'), button: e.button, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey }, window.location.href)) return;
        e.preventDefault(); e.stopPropagation();
        onLeaveAttempt(a.href);
      } : undefined}
    >
      {showTopBar ? (
        <TopBarSlot title={<h1 className="flex items-center gap-2 text-sm font-medium"><IdCard className="size-ds-icon-sm" aria-hidden />{t('title')}</h1>} showContextChip />
      ) : null}
      {onExit && !inWindow ? (
        <button
          type="button"
          onClick={onExit}
          className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <ChevronLeft className="size-ds-icon-sm" />
          {tAgents('backToList')}
        </button>
      ) : null}

      {/* story 4889 (W3 · AC3 §2 모집 화면째 · UI-1 «한 번에 한 장»): the progress is the PAGE's strip (the ds Stepper), the step is ONE panel, and what was chosen so far stands beside it —
          before this the Stepper header, the step and everything were one long card in a 672px column. The equip-skip way has three steps; the app's one-screen start has no strip and no side column. */}
      {oneScreen ? null : (
        <SectionCard className="px-3 py-3" data-testid="recruit-progress">
          <Stepper
            aria-label={t('stepperLabel')}
            steps={stages.map((st) => ({ id: st.n, label: st.label }))}
            current={Math.max(0, stages.findIndex((st) => st.n === step))}
            stateLabels={{ done: t('stepStateDone'), current: t('stepStateCurrent'), upcoming: t('stepStateUpcoming') }}
          />
        </SectionCard>
      )}
      <div className={cn('grid items-start gap-4', oneScreen || inWindow ? 'grid-cols-1' : 'lg:grid-cols-[minmax(0,1fr)_16rem]')}>
      {oneScreen ? null : <RecruitSummary title={t('summaryTitle')} empty={t('summaryEmpty')} items={summaryItems} stacked={inWindow} />}
      <SectionCard className="min-w-0">
        {/* story 4906 (5659 follow-up · PO): the sticky progress row is opaque — a field focused with Tab near the bottom must stop ABOVE it, not under it (WCAG 2.2 «focus not obscured»). The browser keeps a
            scroll-into-view target clear of its scroll-margin, so every control inside the step gets a bottom margin taller than the tallest sticky row (the hero rows carry a line or two of text). Scoped to this panel:
            no shell-wide scroll-padding (that would change the scroll of every other screen). */}
        <SectionCardBody className="space-y-4 [&_:is(input,select,textarea,button,a[href],[tabindex])]:scroll-mb-32" data-testid="recruiter-step-panel">

          {/* ── STEP 1 : 직무 선택 ── */}
          {step === 1 && (
            <div className="space-y-3">
              {bridge && (folderAgents.length > 0 || folderTraceCap) ? (
                <FolderTraceCard
                  trace={folderTraceCap ? folderTrace : undefined}
                  runtimeName={folderTraceCap ? runtimeDisplayName(folderTraceCap) : ''}
                  agents={folderAgents}
                  onRecruit={recruitFromFolder}
                  onStart={(agentId) => bridge.startHere({ agentId })}
                />
              ) : null}
              <p className="text-sm font-semibold text-foreground">{t('roleQuestion')}</p>

              {roleError ? (
                // story #2105 2차 — 로드 실패도 결과다(#2096/#2105 1차와 동일 원칙). fetchRoleTemplates가
                // 재시도 전 setRoleError(false)를 먼저 호출해 매 시도마다 언마운트→리마운트된다.
                <Banner tone="failed" action={<DsButton variant="secondary" onClick={() => void fetchRoleTemplates()}>{t('retry')}</DsButton>}>
                  {t('roleLoadError')}
                </Banner>
              ) : !roleTemplates ? (
                <p className="text-sm text-muted-foreground">{t('roleLoading')}</p>
              ) : (
                <>
                  {/* 선생님 피드백(2026-07-07, ~110직군): 플랫 리스트 탐색 불가 — 검색 + division 그루핑. */}
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 size-ds-icon-sm -translate-y-1/2 text-muted-foreground" aria-hidden />
                    <Input
                      type="text"
                      value={roleQuery}
                      onChange={(e) => setRoleQuery(e.target.value)}
                      placeholder={t('roleSearchPlaceholder')}
                      className="bg-card pl-8 dark:bg-card"
                    />
                  </div>
                  {/* story 4906 (customer lap ②) — the list used to be its own bounded scroller so the «다음» button under it stayed in view; on a 1440×900 screen that left TWO scrolls (the page, and the list: 495px of 6850)
                      and the button still sat below the first screen (y 987). The button row is now sticky at the bottom of the viewport (STEP_ACTIONS_STICKY): ONE scroll — the page — and the button is always in view. */}
                  {inWindow && roleDivisions.length > 1 ? (
                    <div data-testid="recruiter-division-chips">
                      <FilterBar
                        aria-label={t('roleDivisionFilterLabel')}
                        leading={(
                          <>
                            <DsButton variant={roleDivision === null ? 'primary' : 'secondary'} aria-pressed={roleDivision === null} onClick={() => setRoleDivision(null)}>{t('roleDivisionAll')}</DsButton>
                            {roleDivisions.map((label) => (
                              <DsButton key={label} variant={roleDivision === label ? 'primary' : 'secondary'} aria-pressed={roleDivision === label} onClick={() => setRoleDivision(label)}>{label}</DsButton>
                            ))}
                          </>
                        )}
                      />
                    </div>
                  ) : null}
                  <div className="space-y-4" data-testid="recruiter-role-list">
                    {shownRoleGroups.length === 0 ? (
                      <p className="py-6 text-center text-sm text-muted-foreground">{t('roleSearchEmpty')}</p>
                    ) : shownRoleGroups.map((group) => (
                      <div key={group.label} className="space-y-2">
                        <p className="text-micro font-semibold uppercase tracking-wide text-muted-foreground">{group.label}</p>
                        <div className="grid gap-3 sm:grid-cols-2">
                          {group.roles.map((role) => {
                            const Icon = CATEGORY_ICON[role.category] ?? Briefcase;
                            const sel = role.slug === selectedRoleSlug;
                            return (
                              <button
                                key={role.id}
                                type="button"
                                onClick={() => { setSelectedRoleSlug(role.slug); setEquipSkip(false); setHired(null); setStartHere({ kind: 'idle' }); }}
                                className={cn(
                                  'relative flex flex-col gap-2 rounded-xl border p-3 text-left transition-colors',
                                  sel ? 'border-ds-action ring-1 ring-ds-line-control' : 'border-border hover:border-ds-line-control',
                                )}
                              >
                                {sel && <Check className="absolute right-2.5 top-2.5 size-ds-icon-sm text-primary" aria-hidden />}
                                <span className="flex items-center gap-2 text-sm font-bold text-foreground">
                                  <Icon className="size-ds-icon-sm shrink-0 text-muted-foreground" aria-hidden />
                                  {role.name}
                                </span>
                                {role.description && <span className="text-xs leading-relaxed text-muted-foreground">{role.description}</span>}
                                <span className="flex flex-wrap gap-1 pt-0.5">
                                  {role.default_tool_groups.map((g) => (
                                    <span key={g} className="rounded bg-muted px-1.5 py-0.5 font-mono text-micro text-muted-foreground">
                                      {tAgents.has(`toolPermissions.groups.${g}`) ? tAgents(`toolPermissions.groups.${g}`) : g}
                                    </span>
                                  ))}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* story 5ea9bafe(P2): equip-skip이 최상단이면 "역할 채용"이 주 경로라는 게 안 읽힌다는
                  유나 UX 지적 — 카탈로그 하단(escape-hatch)으로 옮기고 톤 낮춤(d82c1092·C3 원 기능
                  그대로, 위치/톤만 변경). */}
              <button
                type="button"
                onClick={() => { setEquipSkip(true); setSelectedRoleSlug(null); }}
                className={cn(
                  'flex w-full items-center justify-between gap-3 rounded-xl border border-dashed p-2.5 text-left text-sm transition-colors',
                  equipSkip ? 'border-ds-action bg-ds-surface-sunk ring-1 ring-ds-line-control' : 'border-border hover:border-ds-line-control',
                )}
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-muted-foreground">{t('equipSkipCardTitle')}</p>
                  <p className="text-xs text-muted-foreground">{t('equipSkipCardBody')}</p>
                </div>
                {equipSkip
                  ? <CheckCircle2 className="size-ds-icon-md shrink-0 text-primary" aria-hidden />
                  : <Badge variant="chip" className="shrink-0 text-micro">{t('equipSkipBadge')}</Badge>}
              </button>

              <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                <Info className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
                {t('roleGuide')}
              </p>
              {oneScreen ? (
                // story 4710 (Yuna 4710-copy §1 · PO 03:3xZ): inside the app the recruiter is this one screen — the role, the access as a default
                // line with [바꾸기], the hero that hires and starts (no key drawn), and the way to the screens as before for anything else
                // story 4906 (codex 2): `contents` — a sticky box cannot leave its parent, and this wrapper starts AFTER the role list; without it the hero would sit below the first screen. Its children join the step panel's flow.
                <div className="contents space-y-3" data-testid="recruiter-one-screen">
                  <div className="space-y-2 border-t border-border pt-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {scopeLine ? <p className="break-keep text-sm text-foreground" data-testid="recruiter-scope-line">{scopeLine}</p> : null}
                      <Button variant="ghost" size="sm" onClick={() => setScopeOpen((v) => !v)} aria-expanded={scopeOpen} data-testid="recruiter-scope-change">
                        {t('scopeChange')}
                      </Button>
                    </div>
                    {scopeOpen || scopeEmpty ? renderScopeChooser() : null}
                  </div>
                  {recruitLimit ? <AgentLimitBanner limit={recruitLimit.limit} free={recruitLimit.free} />
                    : recruitError && <p role="alert" aria-live="assertive" aria-atomic="true" className="text-sm text-destructive" data-testid="recruiter-hire-failed">{recruitError}</p>}
                  {/* story 4973 (선생님 11-16 · PO 11-16 AC2): the one screen has no runtime step, so the tool was always the first one found (Claude Code) and a computer with Codex too offered no way
                      to it. The choice sits INSIDE the pinned start bundle, one small row right above the button — so it is on the first screen, with no scroll, however many roles there are:
                      two or more found → the chips (default = the one last chosen here if the app still finds it, else the first); one → its name on one line (nothing to choose); none → nothing.
                      A pick stands against a list that arrives later (4691 · chooseRuntime). Copy: the found-here keys the runtime step already shows. */}
                  <div className={`space-y-2 ${STEP_ACTIONS_STICKY}`} data-testid="recruiter-step-actions">
                    {bridge && foundHere.length >= 2 ? (
                      <div className="space-y-1" data-testid="recruiter-one-screen-runtime">
                        <p className="text-micro font-semibold uppercase tracking-wide text-muted-foreground">
                          {t('foundHereTitle')}<span className="ml-1 normal-case tracking-normal">· {bridge.device.name}</span>
                        </p>
                        {renderFoundChips()}
                      </div>
                    ) : bridge && foundHere.length === 1 ? (
                      <p className="text-sm text-foreground" data-testid="recruiter-one-screen-runtime-one">
                        {t('foundHereTitle')} · {runtimeDisplayName(foundHere[0]!.cap)} · {t('foundHereVersion', { version: foundHere[0]!.found.version })}
                      </p>
                    ) : null}
                    <Button
                      variant="hero"
                      onClick={pressHero}
                      disabled={!selectedRoleSlug || scopeEmpty || recruiting || startHere.kind === 'busy'}
                      data-testid="recruiter-start-here-button"
                    >
                      {recruiting ? t('hiringShort') : t('startHere')}
                    </Button>
                    <p className="break-keep text-xs text-muted-foreground" data-testid="recruiter-hero-line">
                      {scopeEmpty ? t('startHereNeedProject') : selectedRole ? t('startHereLine', { role: selectedRole.name }) : t('startHereNeedRole')}
                    </p>
                    {startHere.kind === 'failed' ? (
                      <p role="alert" aria-live="assertive" className="text-xs text-foreground" data-testid="recruiter-start-here-failed">{t(startHere.code === 'box_open' ? 'startHereBoxOpen' : 'startHereFailed')}</p>
                    ) : null}
                  </div>
                  <div className="space-y-1">
                    <Button
                      variant="link"
                      onClick={() => setElsewhere(true)}
                      className="h-auto min-h-0 min-w-0 whitespace-normal px-0 py-0 text-left"
                      data-testid="recruiter-connect-elsewhere"
                    >
                      {t('connectElsewhere')}
                    </Button>
                    <p className="break-keep text-xs text-muted-foreground">{t('connectElsewhereNote')}</p>
                  </div>
                </div>
              ) : (
              <div className={`flex justify-end ${STEP_ACTIONS_STICKY}`} data-testid="recruiter-step-actions">
                <Button
                  variant="hero"
                  disabled={!selectedRoleSlug && !equipSkip}
                  onClick={() => setStep(2)}
                >
                  {t('next')}
                </Button>
              </div>
              )}
            </div>
          )}

          {/* ── STEP 2 : 스코프(story d82c1092·NEW·AddAgentForm scope UI 하베스트) ── */}
          {step === 2 && (
            <div className="space-y-4">
              {renderScopeChooser()}

              {equipSkip ? (
                <div className="space-y-3 rounded-xl border border-border bg-ds-surface-sunk p-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground">{tSettings('agentNameLabel')}</label>
                    <Input
                      type="text"
                      value={equipName}
                      onChange={(e) => setEquipName(e.target.value)}
                      placeholder={tSettings('agentNamePlaceholder')}
                      className="bg-card dark:bg-card"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground">{tSettings('agentRoleLabel')}</label>
                    <Select
                      value={equipRole}
                      onChange={(e) => setEquipRole(e.target.value as 'member' | 'admin')}
                      className="bg-card dark:bg-card"
                    >
                      <option value="member">{tSettings('agentRoleMember')}</option>
                      <option value="admin">{tSettings('agentRoleAdmin')}</option>
                    </Select>
                  </div>
                  {/* story #2433(B) — "역할 없이(키만)"도 STEP3(실행환경)이 스킵돼 런타임을 고를
                      길이 없었다(equip-skip은 STEP2 이후 바로 생성). 키만 받는 사람도 런타임은
                      골라야 하므로 여기서도 노출한다(Full 경로 STEP3과 동일 렌더러 공유). */}
                  {renderRuntimePicker()}
                  {equipLimit ? <AgentLimitBanner limit={equipLimit.limit} free={equipLimit.free} />
                    : equipError && <p role="alert" aria-live="assertive" aria-atomic="true" className="text-xs text-destructive">{equipError}</p>}
                </div>
              ) : null}

              <div className={`flex justify-between gap-2 ${STEP_ACTIONS_STICKY}`} data-testid="recruiter-step-actions">
                <Button variant="ghost" onClick={() => setStep(1)}><ChevronLeft className="size-ds-icon-md" />{t('back')}</Button>
                {equipSkip ? (
                  <Button
                    variant="hero"
                    disabled={equipCreating || (scopeMode === 'projects' && scopeProjectIds.length === 0)}
                    onClick={() => void handleEquipCreate()}
                  >
                    {equipCreating ? tc('creating') : t('equipCreateCta')}
                  </Button>
                ) : (
                  <Button
                    variant="hero"
                    disabled={scopeMode === 'projects' && scopeProjectIds.length === 0}
                    onClick={() => setStep(3)}
                  >
                    {t('next')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* ── STEP 3(Full 경로) : 실행환경 + 에이전트(G1) ── */}
          {step === 3 && !equipSkip && (
            <div className="space-y-4">
              {renderRuntimePicker()}

              <div className="space-y-2">
                <p className="text-sm font-semibold text-foreground">{t('agentQuestion')}</p>
                <div className="space-y-2.5 rounded-xl border border-info-border bg-info-tint p-3">
                  <div className="flex w-fit rounded-lg border border-border bg-muted p-1">
                    <button
                      type="button"
                      onClick={() => setAgentMode('new')}
                      className={cn('rounded px-2.5 py-1 text-xs font-semibold', agentMode === 'new' && 'bg-background text-foreground shadow-sm', agentMode !== 'new' && 'text-muted-foreground')}
                    >
                      {t('agentModeNew')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAgentMode('existing')}
                      className={cn('rounded px-2.5 py-1 text-xs font-semibold', agentMode === 'existing' && 'bg-background text-foreground shadow-sm', agentMode !== 'existing' && 'text-muted-foreground')}
                    >
                      {t('agentModeExisting')}
                    </button>
                  </div>
                  {agentMode === 'new' ? (
                    <Input
                      type="text"
                      value={newAgentName}
                      onChange={(e) => setNewAgentName(e.target.value)}
                      placeholder={suggestedAgentName || t('agentNamePlaceholder')}
                      // 이 칸은 info-tint 조상 안이라 불투명 면(bg-card)이 흐린 안내 글자를 받친다(dark:도 불투명 — 부품의 dark:bg-ds-surface-sunk이 덮지 않게).
                      // placeholder:text-muted-foreground는 부품이 이미 내지만, 정적 가드(verify-no-muted-on-tint)는 부품 안의 클래스를 못 봐서 불투명 경계를 읽도록 여기에도 적는다.
                      className="bg-card placeholder:text-muted-foreground dark:bg-card"
                    />
                  ) : (
                    <Select
                      className="bg-card dark:bg-card"
                      value={selectedExistingAgentId}
                      onChange={(e) => {
                        setSelectedExistingAgentId(e.target.value);
                        // story #2667 — 다른 에이전트로 바꾸면 이전 확認은 무효(handleRecruit이
                        // confirmedExistingAgentId 파라미터로만 판단하므로 여기선 뜬 경고만 닫으면
                        // 충분 — 다음 recruit 클릭이 새 agentId로 다시 실측한다).
                        setExistingKeyRotateWarning(null);
                      }}
                    >
                      <option value="">{t('agentSelectPlaceholder')}</option>
                      {((agents) => { const labels = memberOptionLabels(agents.map((a) => ({ ...a, type: 'agent' })), tc); return agents.map((a) => <option key={a.id} value={a.id}>{labels.get(a.id)}</option>); })(existingAgents ?? [])}
                    </Select>
                  )}
                  <p className="flex items-start gap-1.5 text-xs text-foreground">
                    <Sparkles className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
                    {t('agentInlineNote')}
                  </p>
                </div>
              </div>

              {recruitLimit ? <AgentLimitBanner limit={recruitLimit.limit} free={recruitLimit.free} />
                : recruitError && <p role="alert" aria-live="assertive" aria-atomic="true" className="text-sm text-destructive">{recruitError}</p>}

              {/* story #2667 ⓒ — 기존 에이전트가 이미 가진 활성 키(equip-skip 등으로 발급됐을
                  수 있는)를 recruit이 rotate하기 前에 명시 고지. handleRecruit()이 실측 후 이
                  경고를 띄우고 실제 rotate는 여기서 사용자가 확認해야만 이어진다. */}
              {existingKeyRotateWarning && (
                <div className="space-y-2 rounded-md border border-warning-border bg-warning-tint p-3">
                  <p className="text-xs font-semibold text-foreground">{t('recruitExistingKeyWarningTitle')}</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    <b className="text-foreground">{t('recruitExistingKeyWarningBold', { name: existingKeyRotateWarning.agentName })}</b>{' '}
                    {t('recruitExistingKeyWarningBody')}
                  </p>
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => setExistingKeyRotateWarning(null)} disabled={recruiting}>{t('cancel')}</Button>
                    <Button
                      size="sm"
                      className="bg-warning text-foreground hover:bg-warning/90"
                      disabled={recruiting}
                      onClick={() => {
                        const confirmedId = existingKeyRotateWarning.agentId;
                        const confirmedStart = existingKeyRotateWarning.startAfter;
                        setExistingKeyRotateWarning(null);
                        void handleRecruit(confirmedId, confirmedStart);
                      }}
                    >
                      {recruiting ? t('recruiting') : t('recruitExistingKeyWarningCta')}
                    </Button>
                  </div>
                </div>
              )}

              {heroStart === 'link' ? (
                // story 4710 (AC2 · Yuna §3): a browser whose account has a Mac app connected — [이 컴퓨터에서 시작] (hire, then the app link
                // with `?agent=`) is the primary; the key and settings screens are the secondary text link, as before
                // story 4906 (codex 2): `contents` for the same reason as the one-screen wrapper (a sticky hero must have the step panel as its containing block)
                <div className="contents space-y-3" data-testid="recruiter-browser-hero">
                  <div className={`space-y-2 ${STEP_ACTIONS_STICKY}`} data-testid="recruiter-step-actions">
                    <Button variant="hero" onClick={pressHero} disabled={recruiting || startHere.kind === 'busy' || scopeEmpty} data-testid="recruiter-start-here-link-button">
                      {recruiting ? t('hiringShort') : t('startHere')}
                    </Button>
                    <p className="break-keep text-xs text-muted-foreground">{scopeEmpty ? t('startHereNeedProject') : selectedRole ? t('startHereLine', { role: selectedRole.name }) : ''}</p>
                    {startHere.kind === 'ok' ? (
                      <p role="status" aria-live="polite" className="text-xs text-foreground" data-testid="recruiter-start-here-opened">{t('startHereOpened')}</p>
                    ) : null}
                    {startHere.kind === 'failed' ? (
                      <p role="alert" aria-live="assertive" className="text-xs text-foreground" data-testid="recruiter-start-here-failed">{t(startHere.code === 'box_open' ? 'startHereBoxOpen' : 'startHereFailed')}</p>
                    ) : null}
                  </div>
                  <DesktopDownloadCard ctaVariant="outline" />
                  <div className="space-y-1">
                    <Button
                      variant="link"
                      disabled={recruiting}
                      onClick={() => void handleRecruit()}
                      className="h-auto min-h-0 min-w-0 whitespace-normal px-0 py-0 text-left"
                      data-testid="recruiter-connect-elsewhere"
                    >
                      {t('connectElsewhere')}
                    </Button>
                    <p className="break-keep text-xs text-muted-foreground">{t('connectElsewhereNote')}</p>
                  </div>
                  <div className="flex justify-start pt-1">
                    <Button variant="ghost" onClick={() => setStep(2)}><ChevronLeft className="size-ds-icon-md" />{t('back')}</Button>
                  </div>
                </div>
              ) : (
              <div className={`flex justify-between gap-2 ${STEP_ACTIONS_STICKY}`} data-testid="recruiter-step-actions">
                <Button variant="ghost" onClick={() => setStep(2)}><ChevronLeft className="size-ds-icon-md" />{t('back')}</Button>
                <Button variant="hero" disabled={recruiting} onClick={() => void handleRecruit()}>
                  {recruiting ? t('recruiting') : t('recruitCta')}
                </Button>
              </div>
              )}
            </div>
          )}

          {/* ── equip-skip 결과(story d82c1092·STEP3 재사용) — AddAgentForm 2-phase 결과 UX 그대로 ── */}
          {step === 3 && equipSkip && equipResult && (
            <div className="space-y-4">
              {/* story #2105 2차 — 생성 성공도 결과다(#2096/#2105 1차와 동일 원칙). equipResult는 이
                  가드에서 최초 1회만 non-null이 되므로 polite 낭독으로 충분(흐름 차단 아님). */}
              <div role="status" aria-live="polite" aria-atomic="true" className="space-y-3 rounded-md border border-success-border bg-success-tint p-4">
                <p className="text-sm font-semibold text-foreground">{t('equipCreatedTitle', { name: equipResult.name })}</p>
                {equipRuntimeSaveWarning && (
                  <p role="alert" className="flex items-start gap-1.5 rounded-md border border-warning-border bg-warning-tint p-2 text-xs text-foreground">
                    <Info className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
                    {t('equipRuntimeSaveWarning')}
                  </p>
                )}
                {equipResult.api_key ? (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-foreground">{t('equipKeyOnceLabel')}</p>
                    <code className="block break-all rounded border border-border bg-background p-2 font-mono text-xs text-ds-ink-2">
                      {equipResult.api_key}
                    </code>
                    {/* story #2362(2026-07-31) — 여기 있던 「이 포트로 접속하세요」 안내는
                        죽은 안내였다(fakechat은 다이얼아웃 방식, 포트를 안 쓴다). 이 화면이
                        이미 쥔 위 키가 그대로 fakechat이 필요로 하는 그 키라 재사용한다. */}
                    {/* story #4240 — 같은 안내 문구(①②③)라 같은 분절 방지(break-keep). */}
                    <div className="space-y-1 pt-1 text-xs text-foreground break-keep">
                      <p className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="info">SSE</Badge>
                        {tSettings('agentFakechatEnvKeyInstruction')}
                      </p>
                      <p>{tSettings('agentFakechatWebhookOffNote')}</p>
                      <p>
                        {tSettings.rich('agentFakechatSuccessCheck', {
                          code: (chunks) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-editorial-meta text-foreground">{chunks}</code>,
                        })}
                      </p>
                    </div>
                  </div>
                ) : null}
                {equipResult.mcp_config ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      {/* story #4180(카디르 QA CHANGES) — equip-skip도 같은 renderRuntimePicker를
                          렌더해(#2433 B) Codex 선택이 가능하다 — STEP4와 같은 파일명·포맷 분기. */}
                      <p className="text-xs font-medium text-foreground">
                        {t('equipMcpConfigLabel')} <span className="font-mono font-normal text-foreground">{mcpConfigFilename}</span>
                      </p>
                      <Button variant="glass" size="sm" onClick={() => void handleCopyEquipMcp()}>
                        {equipMcpCopied ? <><Check className="size-ds-icon-md" />{t('copied')}</> : <>{t('copy')}</>}
                      </Button>
                    </div>
                    {equipMcpCopyFailed ? <p role="alert" className="text-xs text-foreground">{tc('copyFailedSelectManually')}</p> : null}
                    {runtime === 'codex' && (
                      <p className="text-xs text-foreground">
                        {t('codexConfigTomlPathNote', CODEX_PATH_NOTE_PARAMS)}
                      </p>
                    )}
                    <pre className="overflow-x-auto rounded-md border border-border bg-ds-surface-sunk p-3 text-xs text-ds-ink-2">
                      {buildMcpConfigText(equipResult.mcp_config, runtime)}
                    </pre>
                  </div>
                ) : null}
              </div>
              <div className="flex justify-end">
                <Button variant="hero" onClick={() => onExit?.()}>{t('equipDone')}</Button>
              </div>
            </div>
          )}

          {/* ── STEP 4 : 번들 프리뷰(파일 3종) ── */}
          {step === 4 && recruitResult && selectedRole && (
            <div className="space-y-4">
              {/* story 5ea9bafe(P1-a): 오리엔팅 헤더 — 아래 아티팩트를 왜·어떤 순서로 세팅하는지
                  먼저 프레이밍(신 kit 모델이 구 "번들"보다 암묵적이라 유나 UX 지적).
                  ⛔story #2377 후속(2026-08-01, 유나양 규격 v1.2 §2·§4) — 예전엔 「연결」·「지침」
                  두 단계뿐이었는데, 그 «둘을 전부 정확히» 해도 아무 런타임도 안 깨어난다(실측
                  5/5) — 세션을 실제로 깨우는 ②(「깨우기」)가 화면에 아예 없어 침묵하고 있었다.
                  단계를 셋으로 갈라 ②가 «비어 있으면 그 자리에서 보이게»(A-2 판별선) 한다.
                  A-1(수 하드코딩 금지) — kitOrientingTitle에서 "2가지"/count를 뺐다: 축이
                  늘 때마다(예: 런타임별 단계 수가 갈리는 날) 그 수가 다시 거짓이 되는 재발
                  구조이기 때문이다. */}
              <div className="space-y-2 rounded-xl border border-border bg-ds-surface-sunk p-3">
                <p className="text-sm font-bold text-foreground">{t('kitOrientingTitle', { role: selectedRole.name })}</p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <div className="flex items-start gap-2 rounded-lg border border-border bg-card p-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center leading-none justify-center rounded-full bg-ds-action-soft text-micro font-bold text-primary">1</span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1">
                        <p className="text-xs font-bold text-foreground">{t('kitOrientingConnectLabel')}</p>
                        {/* story #2377 v1.3 §1.5/④ — 'confirmed'만 success(팀이 실제로 실측한
                            날짜 있는 사실). 'config-verified'(openclaw 등)는 host가 config를
                            유효로 저장한 것만 확認됐을 뿐이라 neutral(chip) — success 색을 쓰면
                            A-3 거짓성공의 화면판이 된다(PO+유나 2026-08-05 정정). */}
                        {connectConfirm.tier === 'confirmed' && (
                          <Badge variant="success" className="text-micro">
                            {t('connectConfirmedBadge', { date: connectConfirm.measuredAt ?? '' })}
                          </Badge>
                        )}
                        {connectConfirm.tier === 'config-verified' && (
                          <Badge variant="chip" className="text-micro">{t('connectConfigVerifiedBadge')}</Badge>
                        )}
                        {/* story #2657 — 위 connectConfirm 배지(런타임-클래스 과거 실측)와 별개
                            축: "이 에이전트" 지금 상태(라이브 presence). 병합 금지, 나란히. */}
                        <LiveConnectionBadge agentId={recruitResult.agent_id} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {recruitResult.mcp_config
                          ? (RUNTIME_CONNECT_CLI[runtime]
                              ? <ConnectCliBody command={RUNTIME_CONNECT_CLI[runtime]} />
                              : t('kitOrientingConnectBodyMcp', { runtime: currentRuntimeDisplayName, filename: mcpConfigFilename }))
                          : t('kitOrientingConnectBodyConnector')}
                      </p>
                    </div>
                  </div>
                  {/* ⭐②「깨우기」— 순서상 가장 중요하다(유나양 규격 §2: 없으면 ①③이 무의미).
                      MCP 연결만으로는 세션이 안 깨어나므로, 이 런타임을 실제로 깨우는 방법을
                      여기서 말한다. 매핑에 없는(아직 등재 안 된) 런타임이면 "아직 없다"를
                      명시적으로 말한다 — 침묵하지 않는다(§2 처방 그대로). */}
                  <div className="flex items-start gap-2 rounded-lg border border-border bg-card p-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center leading-none justify-center rounded-full bg-ds-action-soft text-micro font-bold text-primary">2</span>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-foreground">{t('kitOrientingWakeLabel')}</p>
                      {/* story #2434(유나양 규격 v1, 2026-08-03) — "실행하세요"류 지시형은 그 경로를
                          «어디서 구하는지» 안내가 없는 상태에서 되는 것처럼 읽혀 "되는 줄 알고
                          끝냈다가 실제로는 안 깨어나는" 오탐을 만든다. 사실형("…이 세션을
                          깨웁니다. 받는 경로는 아직 제공하지 않습니다")으로 정정 — path는 «명령
                          대상»이 아니라 «이름»으로 강등(t.rich path 태그: font-mono·작게·무채색,
                          링크 색 금지 — 누를 수 있는 것처럼 보이면 안 된다).
                          만료조건 착지(story #2653, 2026-08-14): claude-code는 마켓플레이스
                          add→install 실왕복이 실측됐다 — 단 hermes/openclaw/opencode는 여전히
                          "아직 제공하지 않습니다"가 사실이라 같은 'channel-plugin' 키를 못 씀.
                          claude-code만 'channel-plugin-marketplace' method로 갈라 설치 명령을
                          말한다(설치≠연결 확인 — 실 연결은 배지가 말한다, #2657과 역할 분리). */}
                      <p className="text-xs text-muted-foreground">
                        <WakeMethodBody method={wakeInfo.method} path={wakeInfo.path} />
                      </p>
                      {/* story #2377 §4(발견 가능성) — 연결 안내로 가는 화면 링크가
                          이전엔 0건이었다(URL을 아는 사람만 볼 수 있어 "문서에 있다"가 화면에서는
                          "없다"와 같았다). 화면이 못 담는 런타임별 상세(전체 아홉 종 표)는 이
                          문서로 보내되, 그 «링크 자체»가 화면에 있어야 한다. */}
                      <a
                        href="/connect-guide.txt"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-0.5 inline-block text-xs text-info underline-offset-2 hover:underline"
                      >
                        {t('kitOrientingWakeGuideLink')}
                      </a>
                      {/* story #2434 §3(2) — connector-sdk(Custom/Other)만은 "막힘"이 아니라
                          "직접 만들 수 있음"이다(shared SDK 명세가 이미 public/onboarding-guide.txt에
                          있다). 그 링크가 있어야 위 "아직 제공하지 않습니다" 문구가 과장이 아니게
                          된다 — 이 갈래는 실제로 지금 진행 가능한 경로가 있다는 뜻이라. */}
                      {wakeInfo.method === 'connector-sdk' && (
                        <a
                          href="/onboarding-guide.txt"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-0.5 block text-xs text-info underline-offset-2 hover:underline"
                        >
                          {t('kitOrientingWakeSdkGuideLink')}
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="flex items-start gap-2 rounded-lg border border-border bg-card p-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center leading-none justify-center rounded-full bg-ds-action-soft text-micro font-bold text-primary">3</span>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-foreground">{t('kitOrientingGuideLabel')}</p>
                      {/* story #2648(boss 08-14 재현·PO 특定) — guideFilename(SPRINTABLE_ONBOARDING.md)이
                          공백 없는 장토큰이라 word-break 부재 시 카드 라운드 경계를 뚫고 밖으로 샌다.
                          alert.tsx/toast.tsx/chat-bubble.tsx가 쓰는 [overflow-wrap:anywhere] 관례를 그대로. */}
                      <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t('kitOrientingGuideBody', { filename: guideFilename, josa: pickEulReulJosa(guideFilename) })}</p>
                    </div>
                  </div>
                </div>
                {/* story #2434 §2(유나양 규격) — 3칸 그리드 «아래» 전폭 한 줄. ②가 안 끝나면 전체가
                    안 깨어난다는 사실을 블록 결과로 명시하되, warning/destructive 색은 금지(이건
                    장애가 아니라 미제공 — 경고색을 쓰면 사용자가 "내 설정이 틀렸다"고 오해해 ①로
                    되돌아가 헤맨다). recruitResult.mcp_config 분기는 STEP4 다른 자리(①연결 본문 등)
                    가 이미 쓰는 것을 재사용 — 신규 계약 0. */}
                <p className="mt-1 text-xs text-muted-foreground">
                  {recruitResult.mcp_config ? t('kitOrientingWakeNoteMcp') : t('kitOrientingWakeNoteConnector')}
                </p>
              </div>

              <Alert variant="warning">
                <AlertDescription className="flex items-start gap-2">
                  <span aria-hidden>🔑</span>
                  <span><b>{t('keyOnceTitle')}</b> {recruitResult.mcp_config ? t('keyOnceBody', { filename: mcpConfigFilename }) : t('keyOnceBodyNoMcp')}</span>
                </AlertDescription>
              </Alert>

              {/* story 5ea9bafe(P2): 키 배너가 "아래 .mcp.json"이라고 지칭하므로 .mcp.json 카드를
                  배너 바로 아래(지침 카드보다 먼저)로 순서 정렬 — 예전엔 지침 카드가 먼저라 "아래"가
                  가리키는 게 어긋났다. */}
              {recruitResult.mcp_config ? (
                <div className="overflow-hidden rounded-md border border-border">
                  <div className="flex items-center justify-between gap-2 border-b border-border bg-muted px-3 py-2">
                    <span className="font-mono text-xs text-foreground">📄 {mcpConfigFilename} <span className="text-muted-foreground">{t('mcpFileNote')}</span></span>
                    <CopyDownloadButtons
                      content={mcpConfigText}
                      filename={mcpConfigFilename}
                      copied={copiedMcp}
                      onDownloaded={() => setKeyKept(true)}
                      onCopied={() => {
                        setCopiedMcp(true);
                        setKeyKept(true);
                        // connect-step.tsx의 handleCopy와 같은 트리거(복사 버튼 클릭 — 다운로드는
                        // 양쪽 다 텔레메트리 대상이 아니다)·같은 이름으로 맞춘다.
                        emitOnboardingEvent('config_copied', { agent_id: recruitResult?.agent_id ?? null, flow: 'recruit' });
                      }}
                    />
                  </div>
                  {/* story #4180 — 다운로드 filename은 브라우저가 경로 구분자를 못 담아(Blob
                      다운로드가 "/"를 살리지 못함) "config.toml" 평문으로만 받는다. 실제 저장
                      위치(.codex/config.toml)는 별도 문장으로 명시 — AC1(공식 스키마·경로 안내). */}
                  {runtime === 'codex' && (
                    <p className="border-b border-border bg-ds-background px-3 py-2 text-xs leading-relaxed text-foreground">
                      {t('codexConfigTomlPathNote', CODEX_PATH_NOTE_PARAMS)}
                    </p>
                  )}
                  <pre className="overflow-x-auto bg-ds-surface-sunk p-3 text-xs leading-relaxed">{mcpConfigText}</pre>
                </div>
              ) : (
                // 커넥터-라우팅 런타임(connector/grok/pi/openclaw/opencode)은 mcp_config=null —
                // (story #2857 후속 — hermes는 이제 HTTP_MCP_CAPABLE_RUNTIMES 편입으로 mcp_config를
                // 받아 이 분기를 안 탄다. 옛 목록에 남겨두면 주석이 실제와 어긋나 §0급 오도가 된다.)
                // MCP transport가 없어 .mcp.json 자체가 무의미. 문자열 "null" 렌더/복사 방지(story 6f6ac081 후속).
                <div className="rounded-md border border-dashed border-border bg-ds-surface-sunk p-3 text-xs text-muted-foreground">
                  {t('mcpNotApplicable')}
                </div>
              )}

              <div className="overflow-hidden rounded-md border border-border">
                <div className="flex items-center justify-between gap-2 border-b border-border bg-muted px-3 py-2">
                  <span className="font-mono text-xs text-foreground">📄 {guideFilename} <span className="text-muted-foreground">{t('guideFileNote')}</span></span>
                  <CopyDownloadButtons content={recruitResult.system_prompt} filename={guideFilename} copied={copiedGuide} onCopied={() => setCopiedGuide(true)} />
                </div>
                <p className="flex items-start gap-1.5 border-b border-border bg-ds-background px-3 py-2 text-xs text-muted-foreground">
                  <Info className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
                  {/* story 5ea9bafe(P1-b): "전달하세요"만으론 HOW가 없다는 유나 UX 지적 — 런타임-aware
                      구체적 방법(MCP-native=작업폴더에 두고 읽으라 지시 / 커넥터=수동 연결 完 後 전달). */}
                  {recruitResult.mcp_config
                    ? t('guideFileDeliveryNoteMcp', {
                        filename: guideFilename, promptFile: runtimePromptFileConvention,
                        josa: pickEulReulJosa(guideFilename),
                        promptJosa: pickEunNeunJosa(runtimePromptFileConvention ?? ''),
                      })
                    : t('guideFileDeliveryNoteConnector', { filename: guideFilename, josa: pickEulReulJosa(guideFilename) })}
                </p>
                <pre className="max-h-64 overflow-auto bg-ds-surface-sunk p-3 text-xs leading-relaxed whitespace-pre-wrap">{recruitResult.system_prompt}</pre>
              </div>

              <div className="space-y-2 rounded-md border border-border p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wide text-muted-foreground">🔑 {t('scopeTitle')}</span>
                  <Button variant="ghost" size="sm" onClick={() => setShowRotateConfirm(true)}>
                    <RefreshCw className="size-ds-icon-md" />{t('rotate')}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge variant="success">{t('scopeCore')}</Badge>
                  {recruitResult.tool_allowlist.map((g) => (
                    <span key={g} className="rounded bg-muted px-1.5 py-0.5 font-mono text-micro text-muted-foreground">
                      {tAgents.has(`toolPermissions.groups.${g}`) ? tAgents(`toolPermissions.groups.${g}`) : g}
                    </span>
                  ))}
                  <span className="text-muted-foreground">{t('scopeCoreNote')}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge variant="destructive">{t('scopeBlocked')}</Badge>
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-micro text-muted-foreground line-through opacity-60">admin</span>
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-micro text-muted-foreground line-through opacity-60">destructive</span>
                  <span className="text-destructive">{t('scopeBlockedNote')}</span>
                </div>

                {showRotateConfirm && (
                  <div className="space-y-2 rounded-md border border-warning-border bg-warning-tint p-3">
                    <p className="text-xs font-semibold text-foreground">{t('rotateConfirmTitle')}</p>
                    <p className="text-xs leading-relaxed text-muted-foreground"><b className="text-foreground">{t('rotateConfirmBold')}</b> {t('rotateConfirmBody')}</p>
                    {rotateError && <p role="alert" aria-live="assertive" aria-atomic="true" className="text-xs text-foreground">{rotateError}</p>}
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setShowRotateConfirm(false)} disabled={rotating}>{t('cancel')}</Button>
                      <Button size="sm" className="bg-warning text-foreground hover:bg-warning/90" disabled={rotating} onClick={() => void handleRotateConfirmed()}>
                        {rotating ? t('rotating') : t('rotateConfirmCta')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-2">
                <Button variant="hero" onClick={() => setStep(5)}>{t('next')}</Button>
              </div>
            </div>
          )}

          {/* ── STEP 5 : 검증 + 배치(G5) ── */}
          {step === 5 && recruitResult && (
            <div className="space-y-4">
              {/* story #2792 design:changes(카디르 QA, 2026-08-02) — ②를 「stdio에서 예시프롬프트
                  게이팅」만 고치고 이 문구는 안 고쳐서 절반짜리였다. showVerifyExamplePrompt와
                  같은 근거(agent_verify.py — http만 heartbeat=tool호출이 verify 메커니즘 자체,
                  stdio는 세션 연결만으로 SSE ack가 자동 진행)를 이 안내에도 적용한다 — stdio는
                  "tool을 호출해야 완료된다"가 아니라 "연결되면 자동 완료된다"가 맞는 문장이다. */}
              <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                <Info className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
                {t(
                  resolveVerifyGuideKey(Boolean(recruitResult.mcp_config), recruitResult.default_transport),
                  { runtime: currentRuntimeDisplayName, josa: pickEulReulJosa(currentRuntimeDisplayName) },
                )}
              </p>

              {/* story #4cdad425(prod 에스컬레이트) — 실유저가 탄 표면(채용 위저드·recruit)이 이곳이다.
                  connect-step(#3114)에만 넣었던 「Claude Code 재시작」 명시 안내를 여기에도 둔다 —
                  설정만 붙이고 재시작 안 하면 검증이 영원히 pending(무한 폴링). info 톤(미확認≠에러). */}
              <div className="flex items-start gap-2 rounded-md border border-info-border bg-info-tint px-3 py-2.5 text-xs text-foreground">
                <RotateCw className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
                <span>{tOnboarding('restartAfterConfig')}</span>
              </div>

              {/* story #2404(AC5, PO 확定) — "설정만 넣으면 자동으로 된다"는 오해가 무한 대기의
                  실원인이었다(검증은 실제 tool 호출로만 완료됨). 대기 문구를 지우고 "지금 할 일"을
                  복사 가능한 한 줄로 그 자리에 쥐여 준다. */}
              {rail.showVerifyExamplePrompt && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 rounded-md border border-info-border bg-info-tint px-3 py-2 text-xs">
                    <span className="min-w-0 truncate text-foreground">
                      {t('verifyExampleLabel')} <span className="font-mono text-foreground">&ldquo;{t('verifyExamplePrompt')}&rdquo;</span>
                    </span>
                    <Button variant="outline" size="sm" onClick={() => void handleCopyVerifyPrompt()} className="shrink-0" data-testid="recruiter-verify-prompt-copy">
                      {rail.copiedVerifyPrompt ? <><Check className="size-ds-icon-md" />{t('copied')}</> : <><Copy className="size-ds-icon-md" />{t('copy')}</>}
                    </Button>
                  </div>
                  {/* story #4372 — 복사가 실패해도 버튼만 «복사»로 남던 자리(훅의 copyVerifyPromptFailed를 안 읽음). 온보딩 연결 화면과 같은 패널. */}
                  <VerifyPromptCopyFailedPanel
                    failed={rail.copyVerifyPromptFailed}
                    onDismiss={rail.dismissCopyVerifyPromptFailed}
                    promptText={t('verifyExamplePrompt')}
                    rawTestId="recruiter-verify-prompt-raw"
                  />
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  {t('verifyTitle')}{' '}
                  <span className={cn('text-xs font-normal', recruitResult.default_transport === 'http' ? 'text-info' : 'text-muted-foreground')}>
                    {rail.railStageLabel}
                  </span>
                </p>
                <Button variant="ghost" size="sm" onClick={() => void handleVerify()} disabled={verifying}>
                  <RefreshCw className={cn('size-ds-icon-md', verifying && 'animate-spin')} />{t('verifyRetry')}
                </Button>
              </div>
              <VerifyRail steps={displaySteps} />
              {/* story #4cdad425 ② — 폴링 중 화면이 침묵하면(무한 폴링 가림) 실유저는 멈췄다고 느껴
                  재시도한다(prod 5회). 확인 중임을 명시. verified/timeout이면 자동으로 사라진다. */}
              {awaitingVerification && !timedOut && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="size-ds-icon-sm shrink-0 animate-spin" aria-hidden />
                  {tOnboarding('verifyWaiting')}
                </p>
              )}
              {/* story #4cdad425 ③ — 타임아웃(~60s) 시 침묵 대신 진단 힌트. info 톤(연결이 아직 «확인
                  안 됨»이지 «실패»가 아님·빨강 안 씀). text-foreground on info-tint(#2420). */}
              {timedOut && (
                <div role="status" aria-live="polite" className="rounded-md border border-info-border bg-info-tint px-3 py-2.5 text-xs text-foreground">
                  <p className="font-medium">{tOnboarding('verifyTimeoutTitle')}</p>
                  <p className="mt-1">{tOnboarding('verifyTimeoutHint')}</p>
                </div>
              )}
              {/* story #2404(AC5, PO 확定) — "이미 가능한데 사용자가 모르는" 상태를 없앤다. 처음부터
                  보인다(폴링 실패 N회 뒤가 아님) — 검증은 관문이 아니라 확인일 뿐이라는 것 자체가
                  즉시 알려져야 하는 사실이다. 주 동선(위 예시 프롬프트)보다 약하게(muted). */}
              {!verified && (
                <p className="text-xs text-muted-foreground">{t('verifySkippableHint')}</p>
              )}
              {verified && (
                // story #2410 ③-1(유나 판정, 2026-08-02) — connect-step과 같은 키·같은 role/aria.
                // recruiter STEP5는 채용할 때마다 반복되는 화면이라 접근성 누락의 대가가 connect-step
                // (신규 가입 온보딩, 1회성)보다 크다는 것이 결함으로 판정된 근거. 레일이 이미 단계
                // 전환을 aria-live로 말하므로 이 배너는 "완료" 한 마디만 — 중복 낭독하지 않는다.
                // story #2590(TIER3) — tint 위 계열색 글자는 text-foreground(#2420 규칙).
                <div role="status" aria-live="polite" aria-atomic="true" className="rounded-md border border-success bg-success-tint px-3 py-2.5 text-sm text-foreground">
                  {tOnboarding('verifiedBanner')}
                </div>
              )}

              <div className="flex items-center gap-3 rounded-md border border-success bg-success-tint p-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground">
                  {firstGraphemes(activeAgentName, 1) || '🪪'}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-sm font-bold text-foreground">
                    {activeAgentName || t('deployedAgentFallback')}
                    <Badge variant="success">{t('deployedMember')}</Badge>
                  </p>
                  <p className="text-xs text-foreground">{selectedRole?.name} · {t('deployedNote')}</p>
                </div>
                {/* story #2224(선생님 정정 2026-07-30, 진입점 전수 스윕) — `/board` 삭제 후
                    `/flow?view=list`로 흡수. 라벨("보드에서 보기")은 목적지 콘텐츠(칸반)가
                    그대로라 안 바꿨다 — bare href는 proxy.ts MIGRATED_RESOURCES 안전망이
                    org/project 쿠키로 해소한다. */}
                <Link href={flatHref('/flow?view=list')} className="shrink-0 text-xs font-semibold text-primary hover:underline">{t('viewInBoard')} →</Link>
              </div>

              <p className="flex items-start gap-1.5 text-xs text-info">
                <Sparkles className="mt-0.5 size-ds-icon-sm shrink-0" aria-hidden />
                {t('executionBoundaryNote')}
              </p>

              {/* story 4680 (D2 · 4677 · Yuna G-2): the agent starts on this computer — inside the app one hand (the bridge opens the
                  setup page with this agent chosen · 4565 way), from a browser the app link with `?agent=` (+ the download card for a
                  computer with no app). Only for a runtime the app runs (PO 5065 ①: startHereMode) — then the one hero on this
                  screen and [완료] is glass; otherwise the screen is as it was. */}
              {startHereMode(Boolean(bridge), currentCapability) ? (
              <div className="space-y-2 border-t border-border pt-3" data-testid="recruiter-start-here">
                {bridge ? (
                  <Button variant="hero" onClick={() => void handleStartHere()} disabled={startHere.kind === 'busy'} data-testid="recruiter-start-here-button">
                    {t('startHere')}
                  </Button>
                ) : (
                  <Button variant="hero" asChild data-testid="recruiter-start-here-link">
                    <a href={appSetupLink(null, undefined, { agent: recruitResult.agent_id })}>{t('startHere')}</a>
                  </Button>
                )}
                {startHere.kind === 'ok' ? (
                  <p role="status" aria-live="polite" className="text-xs text-foreground" data-testid="recruiter-start-here-opened">{t('startHereOpened')}</p>
                ) : null}
                {startHere.kind === 'failed' ? (
                  <p role="alert" aria-live="assertive" className="text-xs text-foreground" data-testid="recruiter-start-here-failed">{t(startHere.code === 'box_open' ? 'startHereBoxOpen' : 'startHereFailed')}</p>
                ) : null}
                {/* 4435: the switch is the app's own (its menu) — the page only says where (PO Q-a: a page never turns it on) */}
                <p className="break-keep text-xs text-muted-foreground" data-testid="recruiter-own-mcp-note">{t('ownMcpNote')}</p>
                {/* Yuna 5065: the shared card's [다운로드] under this hero is outline — one primary on the screen */}
                {!bridge ? <DesktopDownloadCard ctaVariant="outline" /> : null}
              </div>
              ) : null}

              <div className="flex justify-between gap-2 pt-2">
                <Button variant="ghost" onClick={() => setStep(4)}><ChevronLeft className="size-ds-icon-md" />{t('back')}</Button>
                {/* story #3179(S3c) — /dashboard 폐합, 홈=chat 재조준. story #4017 — 목적지 모듈. story 4680: glass while [이 컴퓨터에서
                    시작] is the hero; the old rule (hero once verified) otherwise */}
                {inWindow ? (
                  <Button variant={startHereMode(Boolean(bridge), currentCapability) ? 'glass' : verified ? 'hero' : 'glass'} data-testid="recruiter-finish-in-window" onClick={() => { if (onFinish?.() !== false) handleFinish(); }}>{t('finish')}</Button>
                ) : (
                  <Link href={chatsHref} onClick={handleFinish}><Button variant={startHereMode(Boolean(bridge), currentCapability) ? 'glass' : verified ? 'hero' : 'glass'}>{t('finish')}</Button></Link>
                )}
              </div>
            </div>
          )}
        </SectionCardBody>
      </SectionCard>
      </div>
    </div>
  );
}
