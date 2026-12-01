'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { fetchWithAuth } from '@/lib/db/client';
import { extractBackendErrorMessage } from '@/lib/api-error-message';
import { isSystemPublisher } from '@/lib/runtime-capabilities';
import { cyclicStages, type EventDefinitionResponse } from '@/components/loops/loop-create-dialog';
import { RecipeRoleMappingFields, type ChannelConnectionOption, type GenerationConnectorOption } from '@/components/organization/recipe-role-mapping-fields';
import type { useToast } from '@/components/ui/toast';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { presetName } from '@/lib/platform-preset-copy';
import { useFlatHref } from '@/hooks/use-flat-href';
import { requiredMappingStages, submittableRoleMapping } from '@/lib/recipe-role-slots';

interface MemberOption {
  id: string;
  name: string;
  type?: string;
  runtime_type?: string | null;
}

// story #3316 — organization/events 카탈로그에 빠져 있던 "프로젝트에 적용" 진입점. gallery
// (workflow-template-gallery-section.tsx, 프로젝트 설정 화면)는 이미 프로젝트 컨텍스트 안이라
// projectId를 props로 받지만, 이 다이얼로그는 org 레벨 카탈로그에서 열리므로 프로젝트 자체를
// 먼저 골라야 한다 — 그 한 가지 차이 말고는 role_mapping 입력/적용/warnings 렌더 전부 gallery와
// 동일 계약(POST .../apply body {project_id, role_mapping} 그대로 재사용, 신규 엔드포인트 없음).
export function ApplyRecipeDialog({
  target, open, onOpenChange, t, tc, addToast,
}: {
  target: (EventDefinitionResponse & { id: string }) | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: ReturnType<typeof useTranslations>;
  tc: ReturnType<typeof useTranslations>;
  addToast: ReturnType<typeof useToast>['addToast'];
}) {
  const flatHref = useFlatHref(); // story #4231 — flat 링크 `?p=`
  const { orgId } = useDashboardContext();
  // story #4106(페드루 PO 실측 2026-09-21, PR #4478/#4479 리뷰 계기) — channelConnect ns의
  // 기존 channelLoadFailed 키 재사용(#4103과 동형, 신규 문구 발명 0).
  const tChannel = useTranslations('channelConnect');
  const tPreset = useTranslations('recipePreset');
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectId, setProjectId] = useState('');
  // story #4243 — 사람 + 에이전트(예전엔 `?type=agent`로 에이전트만). stage마다 정의의 role_actor_kinds로 거른다.
  const [members, setMembers] = useState<MemberOption[]>([]);
  // story #4090(alembic 0385) — org 스코프(project 무관, channel-connections는 org
  // 소속)라 project 전환 useEffect가 아니라 다이얼로그 open 시 1회만 불러온다.
  const [channelConnections, setChannelConnections] = useState<ChannelConnectionOption[]>([]);
  // story #4101 — 같은 org 스코프 원칙(project 무관, 다이얼로그 open 시 1회).
  const [generationConnectors, setGenerationConnectors] = useState<GenerationConnectorOption[]>([]);
  // story #4106 — #3521 agentsLoadFailed와 동형 축을 채널·연산 두 leg에도: fetch 실패/
  // 로딩 中을 "0건"과 구분한다(안 그러면 «없어요»+플래시가 네트워크 문제를 진짜 0건으로
  // 오독시킨다). 3값 — 로딩 中(초기)·loaded(성공, 빈 배열일 수 있음)·failed.
  const [channelConnectionsStatus, setChannelConnectionsStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [generationConnectorsStatus, setGenerationConnectorsStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [roleMapping, setRoleMapping] = useState<Record<string, string>>({});
  const [loadingProjectData, setLoadingProjectData] = useState(false);
  // story #3521(유나 §22-2, PO 確定 2026-09-05) — memberRes leg 실패 여부. agents=[]가
  // 진짜 0명인지 못 불러온 건지 갈라야 select 옆 문구가 정직해진다.
  const [agentsLoadFailed, setAgentsLoadFailed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  // story 5083 — where this event is already applied (the delete refusal says only «N places»; the admin has to find WHICH project to unapply): the organisation as a whole · the projects
  const [applied, setApplied] = useState<{ orgWide: boolean; projectIds: Set<string> }>({ orgWide: false, projectIds: new Set() });
  // the one confirm of taking an application back (inside the window — no second dialog): which scope is being asked about
  const [unapplyAsk, setUnapplyAsk] = useState<'project' | 'org' | null>(null);
  const [unapplying, setUnapplying] = useState(false);

  // (the newest read wins: an answer that comes back after the window was pointed at another event — or after a newer read — is dropped, it must not paint the wrong marks)
  const appliedRead = useRef(0);
  const loadApplied = useCallback(() => {
    if (!target) return;
    const mine = ++appliedRead.current;
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/events/definitions/${target.id}/applied-scopes`);
        if (!res.ok) return; // (no marks — the window works as before)
        const json = await res.json() as { org_wide?: boolean; project_ids?: string[] };
        if (mine !== appliedRead.current) return;
        setApplied({ orgWide: !!json.org_wide, projectIds: new Set(json.project_ids ?? []) });
      } catch { /* no marks */ }
    })();
  }, [target]);

  const loadChannelConnections = useCallback(() => {
    if (!orgId) { setChannelConnectionsStatus('loaded'); return; }
    setChannelConnectionsStatus('loading');
    void (async () => {
      try {
        // story #4090 — org 스코프 목록이라 project 선택과 무관하게 1회만(휴먼용 목록,
        // organization/channels 화면과 동일 BFF — agent-visible 별도 축은 이 화면이
        // 아니다).
        const res = await fetchWithAuth(`/api/organizations/${orgId}/channel-connections`);
        if (!res.ok) { setChannelConnectionsStatus('failed'); return; }
        const json = await res.json() as { data?: ChannelConnectionOption[] } | ChannelConnectionOption[];
        setChannelConnections(Array.isArray(json) ? json : (json.data ?? []));
        setChannelConnectionsStatus('loaded');
      } catch {
        setChannelConnectionsStatus('failed');
      }
    })();
  }, [orgId]);

  const loadGenerationConnectors = useCallback(() => {
    if (!orgId) { setGenerationConnectorsStatus('loaded'); return; }
    setGenerationConnectorsStatus('loading');
    void (async () => {
      try {
        // story #4101 — active_only=true(revoked는 애초에 선택지 밖, RecipeRoleMappingFields
        // 의 status 필터와 이중 방어 — BE가 이미 걸러 주면 FE 필터는 no-op).
        const res = await fetchWithAuth(`/api/organizations/${orgId}/generation-connectors?active_only=true`);
        if (!res.ok) { setGenerationConnectorsStatus('failed'); return; }
        const json = await res.json() as { data?: { connectors?: GenerationConnectorOption[] } };
        setGenerationConnectors(json.data?.connectors ?? []);
        setGenerationConnectorsStatus('loaded');
      } catch {
        setGenerationConnectorsStatus('failed');
      }
    })();
  }, [orgId]);

  useEffect(() => {
    if (!open) return;
    opening.current += 1;
    setProjectId('');
    setMembers([]);
    setChannelConnections([]);
    setGenerationConnectors([]);
    setRoleMapping({});
    setError(null);
    setWarnings([]);
    setUnapplyAsk(null);
    setApplied({ orgWide: false, projectIds: new Set() });
    loadApplied();
    void (async () => {
      const res = await fetchWithAuth('/api/projects');
      if (!res.ok) return;
      const json = await res.json() as { data?: { id: string; name: string }[] };
      setProjects((json.data ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)));
    })();
    loadChannelConnections();
    loadGenerationConnectors();
  }, [open, orgId, loadChannelConnections, loadGenerationConnectors, loadApplied]);

  const loadProjectData = useCallback(() => {
    if (!projectId || !target) { setMembers([]); setRoleMapping({}); setAgentsLoadFailed(false); return; }
    setLoadingProjectData(true);
    setError(null);
    setWarnings([]);
    setAgentsLoadFailed(false);
    void (async () => {
      try {
        // story #3519(§16-7 2부, PO 確定 2026-09-05) — 둘 다 부수(ok?채움:빈값)인데 격리
        // 없이 같은 Promise.all 안에 있어, 하나가 네트워크단 reject하면 나머지도 조용히
        // 빈 값이 됐다 — "에이전트 없음"처럼 보이지만 실은 네트워크 실패인 자리.
        const [memberRes, bindingsRes] = await Promise.all([
          fetchWithAuth(`/api/team-members?project_id=${projectId}`).catch(() => null),
          fetchWithAuth(`/api/events/definitions/${target.id}/bindings?project_id=${projectId}`).catch(() => null),
        ]);
        // story #3521(유나 §22-2, PO 確定 2026-09-05) — memberRes 실패는 "에이전트 없음"
        // (진짜 0명)과 다른 사실이다. 여기서만 갈린다 — agents가 빈 배열인 건 둘 다
        // 동일하니 별도 플래그로 원인을 들고 나간다.
        if (memberRes?.ok) {
          const json = await memberRes.json() as { data?: MemberOption[] } | MemberOption[];
          const loaded = Array.isArray(json) ? json : (json.data ?? []);
          // story #3994 — 「시스템 발행」에 워크플로 역할을 매핑하는 것 자체가 의미
          // 없다(연결 대상이 아닌 내부 멤버) — 고르는 자리에서 제외.
          setMembers(loaded.filter((m) => !isSystemPublisher(m.runtime_type)));
        } else {
          setMembers([]);
          setAgentsLoadFailed(true);
        }
        if (bindingsRes?.ok) {
          const j = await bindingsRes.json() as { bindings?: Record<string, string> };
          setRoleMapping(j.bindings ?? {});
        } else {
          setRoleMapping({});
        }
      } finally {
        setLoadingProjectData(false);
      }
    })();
  }, [projectId, target]);

  useEffect(() => { loadProjectData(); }, [loadProjectData]);
  // which opening of the window an unapply belongs to: it is a closure of the render it was started in — when it ends after the window was closed and opened again (even for the same event) or pointed at another
  // event, what it would read is not about what is shown now, so it reads nothing (the picker is shut while it is waited for, so the chosen project cannot change under it)
  const opening = useRef(0);
  useEffect(() => { setUnapplyAsk(null); }, [projectId]);

  if (!target) return null;
  const stages = cyclicStages(target);
  // story #4243 — 사람 역할(human 선언) stage는 비워도 적용된다. 그 밖은 예전처럼 필수.
  const requiredStages = requiredMappingStages(stages, target.stage_metadata, target.role_actor_kinds);
  // story #4090 — 채널-대상 stage가 아예 없는 정의(레시피 1호 외 대부분)면 채널 목록
  // 로딩/빈 상태 문구 자체가 노이즈다(#4075 "0건이면 섹션 숨김" 원칙과 동형).
  const hasChannelStage = stages.some((s) => target.stage_metadata[s]?.capability?.target === 'channel_connection');
  // story #4101 — 같은 원칙, generation_connector 대상 stage가 없는 정의면 연산 커넥터
  // 목록/빈 상태 문구 자체를 안 그린다.
  const hasGenerationStage = stages.some((s) => target.stage_metadata[s]?.capability?.target === 'generation_connector');

  const submit = async () => {
    if (!projectId) return;
    const missing = requiredStages.filter((s) => !roleMapping[s]);
    if (missing.length > 0) {
      setError(t('eventApplyMissingRoles', { stages: missing.join(', ') }));
      return;
    }
    setApplying(true);
    setError(null);
    setWarnings([]);
    // story #4243 — 비워 둔 선택(사람 stage 등)과 승인이 stage 밖인 읽기 전용 stage는 싣지 않는다.
    const chosen = submittableRoleMapping(roleMapping, target.stage_metadata, target.role_actor_kinds);
    try {
      const res = await fetchWithAuth(`/api/events/definitions/${target.id}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project_id: projectId, role_mapping: chosen }),
      });
      const data = await res.json() as {
        ok?: boolean; bindings_upserted?: number; warnings?: string[]; error?: { message?: string };
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error?.message ?? t('eventApplyErrorGeneric'));
      }
      if ((data.warnings ?? []).length > 0) {
        setWarnings(data.warnings ?? []);
      } else {
        // story #4118 — bindings_upserted=0(예: 기존과 동일한 role_mapping 재제출)이면
        // "배정 0건 저장 완료"라는 어색한 문장 대신 별도 무변경 문구로.
        const upserted = data.bindings_upserted ?? 0;
        addToast({
          type: 'success',
          title: upserted > 0
            ? t('eventApplySuccessToast', { count: upserted })
            : t('eventApplySuccessNoChangeToast'),
        });
        onOpenChange(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('eventApplyErrorGeneric'));
    } finally {
      setApplying(false);
    }
  };

  // story 5083 — take an application back: the scope is named (this project · the organisation as a whole); the server decides (a repeat still running there is a 409 in its own sentence)
  const unapply = async (scope: 'project' | 'org') => {
    if (scope === 'project' && !projectId) return;
    const mine = opening.current;
    setUnapplying(true);
    setError(null);
    try {
      const query = scope === 'project' ? `project_id=${encodeURIComponent(projectId)}` : 'scope=org';
      const res = await fetchWithAuth(`/api/events/definitions/${target.id}/bindings?${query}`, { method: 'DELETE' });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        setError(extractBackendErrorMessage(body, t) ?? t('eventApplyErrorGeneric'));
        return;
      }
      addToast({ type: 'success', title: t('eventUnapplySuccessToast') });
      setUnapplyAsk(null);
      if (mine !== opening.current) return; // (the window was closed and opened again, or pointed at another event, while this was going: nothing read here is about what is shown now)
      loadApplied();
      loadProjectData(); // (the chosen project's role mapping may have come from the organisation-wide rows too: read it again, whichever scope was unapplied — a no-op when no project is chosen)
    } catch {
      setError(t('eventApplyErrorGeneric'));
    } finally {
      setUnapplying(false);
    }
  };

  const unapplyBox = (scope: 'project' | 'org') => (
    <div className="space-y-2 rounded-md border border-input px-2.5 py-2 text-xs" data-testid={`apply-recipe-unapply-${scope}`}>
      {scope === 'org' ? <p className="text-muted-foreground">{t('eventUnapplyOrgNote')}</p> : null}
      {unapplyAsk === scope ? (
        <>
          <p className="text-foreground">{scope === 'project' ? t('eventUnapplyConfirmBody') : t('eventUnapplyOrgConfirmBody')}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setUnapplyAsk(null)} disabled={unapplying}>{tc('cancel')}</Button>
            <Button variant="destructive" size="sm" onClick={() => void unapply(scope)} disabled={unapplying}>{t('eventUnapplyConfirmCta')}</Button>
          </div>
        </>
      ) : (
        <Button variant="outline" size="sm" onClick={() => setUnapplyAsk(scope)} disabled={unapplying || applying}>
          {scope === 'project' ? t('eventUnapplyCta') : t('eventUnapplyOrgCta')}
        </Button>
      )}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!applying) onOpenChange(next); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('eventApplyDialogTitle', { name: presetName(target, tPreset) })}</DialogTitle>
          <DialogDescription>{t('eventApplyRoleMappingHint')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          <label htmlFor="apply-recipe-project" className="text-xs font-medium text-muted-foreground">
            {t('eventApplyProjectLabel')}
          </label>
          <select
            id="apply-recipe-project"
            className="w-full rounded-md border border-input bg-background px-3 py-1.5 text-base lg:text-sm focus:outline-none focus:ring-1 focus:ring-ring"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            disabled={unapplying}
          >
            <option value="">{t('eventApplyProjectPlaceholder')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{applied.projectIds.has(p.id) ? t('eventApplyProjectApplied', { name: p.name }) : p.name}</option>
            ))}
          </select>
        </div>

        {applied.orgWide ? unapplyBox('org') : null}
        {projectId && applied.projectIds.has(projectId) ? unapplyBox('project') : null}

        {!projectId ? (
          <p className="text-xs text-muted-foreground">{t('eventApplySelectProjectHint')}</p>
        ) : loadingProjectData ? (
          <p className="text-xs text-muted-foreground">{t('eventApplyLoadingBindings')}</p>
        ) : (
          <div className="space-y-2.5">
            {/* story #3521(유나 §22-2, PO 確定 2026-09-05) — agents=[]의 두 원인(진짜 0명·
                못 불러옴)을 문구로 갈라 select 옆에 둔다. 지금까지 이 자리엔 어느 쪽도
                텍스트가 없었다(조용히 빈 드롭다운). */}
            {agentsLoadFailed ? (
              <div className="flex items-center justify-between gap-2 rounded-md border border-destructive bg-destructive-tint px-2.5 py-1.5 text-xs text-foreground" data-testid="apply-recipe-agents-load-error">
                <span>{t('eventApplyAgentsLoadError')}</span>
                <Button variant="outline" size="sm" onClick={loadProjectData}>{t('eventApplyAgentsRetry')}</Button>
              </div>
            ) : members.length === 0 ? (
              <p className="text-xs text-muted-foreground" data-testid="apply-recipe-agents-empty">{t('eventApplyAgentsEmpty')}</p>
            ) : null}
            {/* story #4106(페드루 PO 실측, PR #4478/#4479 리뷰 계기) — hasChannelStage/
                hasGenerationStage는 무변(0건이면 섹션 자체를 숨긴다는 #4075/#4090 원칙
                그대로), 그 안에서 fetch 실패/로딩 中을 "0건"과 갈랐을 뿐 — #3521
                agentsLoadFailed와 동형 3값. 로딩 中엔 문장 0(성공/실패를 아직 모르는데
                먼저 보이면 오독), failed면 실패 문구+재시도, loaded인데 0건일 때만
                기존 empty 문구. */}
            {hasChannelStage && channelConnectionsStatus === 'failed' ? (
              <div className="flex items-center justify-between gap-2 rounded-md border border-destructive bg-destructive-tint px-2.5 py-1.5 text-xs text-foreground" data-testid="apply-recipe-channels-load-error">
                <span>{tChannel('channelLoadFailed')}</span>
                <Button variant="outline" size="sm" onClick={loadChannelConnections}>{t('eventApplyAgentsRetry')}</Button>
              </div>
            ) : hasChannelStage && channelConnectionsStatus === 'loaded' && channelConnections.filter((c) => c.status === 'active').length === 0 ? (
              <p className="text-xs text-muted-foreground" data-testid="apply-recipe-channels-empty">{t('eventApplyChannelsEmpty')}</p>
            ) : null}
            {hasGenerationStage && generationConnectorsStatus === 'failed' ? (
              <div className="flex items-center justify-between gap-2 rounded-md border border-destructive bg-destructive-tint px-2.5 py-1.5 text-xs text-foreground" data-testid="apply-recipe-generation-connectors-load-error">
                <span>{t('eventApplyGenerationConnectorsLoadError')}</span>
                <Button variant="outline" size="sm" onClick={loadGenerationConnectors}>{t('eventApplyAgentsRetry')}</Button>
              </div>
            ) : hasGenerationStage && generationConnectorsStatus === 'loaded' && generationConnectors.filter((c) => c.status === 'active').length === 0 ? (
              <p className="text-xs text-muted-foreground" data-testid="apply-recipe-generation-connectors-empty">
                {t('eventApplyGenerationConnectorsEmpty')}{' '}
                {/* story #4116(#4112 시안 §6) — 빈 상태 문장 끝에 목적지 링크. */}
                <Link href={flatHref('/organization/generation-connectors')} className="text-primary underline">
                  {t('eventApplyGenerationConnectorsEmptyLinkAction')}
                </Link>
              </p>
            ) : null}
            <RecipeRoleMappingFields
              stages={stages}
              stageMetadata={target.stage_metadata}
              members={members}
              roleActorKinds={target.role_actor_kinds}
              channelConnections={channelConnections}
              generationConnectors={generationConnectors}
              roleMapping={roleMapping}
              onChange={(stage, value) => setRoleMapping((prev) => ({ ...prev, [stage]: value }))}
              agentPlaceholder={t('eventApplyAgentPlaceholder')}
              personPlaceholder={t('recipeApplyV2PersonPlaceholder')}
              memberPlaceholder={t('recipeApplyV2MemberPlaceholder')}
              approvalNote={(surface) => (surface === 'doc_approval' ? t('recipeApplyV2ApprovalOnDocApproval') : t('recipeApplyV2ApprovalOnDraftGate'))}
              channelPlaceholder={t('eventApplyChannelPlaceholder')}
              generationConnectorPlaceholder={t('eventApplyGenerationConnectorPlaceholder')}
            />
          </div>
        )}

        {warnings.length > 0 ? (
          <div className="space-y-1 rounded-md border border-warning-border bg-warning-tint p-2 text-xs text-foreground">
            <p className="font-medium text-warning-strong">{t('eventApplyWarningsHeading')}</p>
            <ul className="list-disc space-y-0.5 pl-4">
              {warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          </div>
        ) : null}

        {error ? (
          <p role="alert" aria-live="assertive" className="rounded-md border border-destructive bg-destructive-tint px-3 py-2 text-xs text-foreground">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={applying}>{tc('cancel')}</Button>
          <Button
            onClick={() => void submit()}
            disabled={applying || !projectId || loadingProjectData || requiredStages.some((s) => !roleMapping[s])}
          >
            {applying ? t('eventApplySubmitting') : t('eventApplySubmit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
