'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArtifactViewer } from './artifact-viewer';
import { fetchJson, loadArtifactThreads, loadArtifactThreadsAndVersions, loadPendingCanonicalizeVersion } from './artifact-section';
import {
  adaptArtifactDetail, loadArtifactVersion, mergeVersionSummaries, type ArtifactVersion, type MemberRef, type VisualArtifact, type BeVisualArtifactDetail,
} from '@/services/canvas';
import type { CommentThread } from '@/services/canvas-comments';
import type { ArtifactNode } from '@/services/canvas-nodes';
import { listSpecPins, type SpecPin } from '@/services/canvas-spec-pins';
import { useSyntheticParentTabHistory } from '@/hooks/use-synthetic-parent-tab-history';
import { useMemberNameFallback } from '@/hooks/use-member-name-fallback';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { useFlatHref } from '@/hooks/use-flat-href';
import { TopBarSlot } from '@/components/nav/top-bar-slot';
import { PageFrame } from '@/components/ds/page-frame';
import { Skeleton, SkeletonGroup } from '@/components/ds/skeleton';
import { EmptyState } from '@/components/ds/empty-state';
import { LAYER } from '@/components/ds/layers';
import { cn } from '@/lib/utils';
import type { ChatReturn } from '@/lib/chat-return-href';
import { ArtifactContextRow, type ArtifactParent } from './artifact-context-row';

interface DetailItem {
  artifact: VisualArtifact;
  versions: ArtifactVersion[];
  threads: CommentThread[];
  nodes: ArtifactNode[];
  pendingCanonicalizeVersion: number | null;
  specPins: SpecPin[];
  /** story #4343(유나) — 프로젝트 범위 이름표(`/api/members?project_id=` · 보드 · 스토리 패널과 같은 원천). 받지 못했으면 빈 표. */
  projectMembers: Record<string, MemberRef>;
}

type DetailState = DetailItem | null | 'not_found';

async function loadArtifactParent(artifact: { story_id?: string | null; epic_id?: string | null; doc_id?: string | null }): Promise<ArtifactParent | null> {
  const found = artifact.story_id ? { kind: 'story' as const, id: artifact.story_id, url: `/api/stories/${artifact.story_id}` }
    : artifact.epic_id ? { kind: 'epic' as const, id: artifact.epic_id, url: `/api/goals/${artifact.epic_id}` }
    : artifact.doc_id ? { kind: 'doc' as const, id: artifact.doc_id, url: `/api/docs/preview?q=${encodeURIComponent(artifact.doc_id)}` }
    : null;
  if (!found) return null;
  const data = await fetchJson<{ title?: string | null }>(found.url);
  return data?.title ? { kind: found.kind, id: found.id, title: data.title } : null; // no title (not found · not readable) = no link: nothing is invented
}

const NO_MEMBERS: Record<string, MemberRef> = {};

/**
 * story #2713(결함·발견성·가치) — standalone(story/doc/epic 미연결) 아티팩트의 상세 진입점.
 * `ArtifactSection`(스토리 상세 부착형, storyId 필수)과 갤러리 `ArtifactExpandDialog`(순수
 * 프리뷰, threads 자체를 안 받음) 둘 다 이 자리를 못 채운다 — 이 컴포넌트는 그 둘 사이,
 * 단건 artifactId만으로 `ArtifactSection`과 동형 로더(threads·specPins·canonicalize)를
 * 재사용해 `ArtifactViewer`를 직접 그린다(신규 코멘트/핀 저장 로직 0 — 기존 reply/resolve
 * 엔드포인트 그대로).
 *
 * story #2725(후속 착지) — 당시엔 "새 좌표 코멘트를 처음부터 남기는" UI가 FE 어디에도 없었다
 * (`ArtifactViewer`의 `commentsComingSoon`은 미착지 트랙의 자리표시자였음). 이제
 * `onCreateThread`(핀 추가 모드→캔버스 픽→작성)로 착지 — standalone 표면에서도 동형(아래
 * `handleCreateThread`).
 */
export function ArtifactDetailView({ artifactId, projectId, backTo = null }: { artifactId: string; projectId?: string; /** story 5065 — the chat room (and line) the person came from (already read by the page from the exact token shape) */ backTo?: ChatReturn | null }) {
  const t = useTranslations('canvas');
  const tc = useTranslations('common');
  const flatHref = useFlatHref();
  useSyntheticParentTabHistory('/more');
  const [state, setState] = useState<DetailState>(null);
  const [parent, setParent] = useState<ArtifactParent | null>(null);
  // story #4343(유나 · PO 11:22Z) — 이 화면만 memberMap을 안 넘겨 레일 · 코멘트 작성자가 전부 «알 수 없는 구성원»이었다(develop의 한 줄이
  // 이 PR로 버전 수만큼 늘며 드러남). 이름표 = 프로젝트 범위(스토리 패널과 같은 원천) + 거기 없는 작성자만 조직 범위(#4300 useMemberNameFallback).
  // 프로젝트 표는 상세와 함께 받아 한 번에 그린다(«알 수 없음»이 먼저 떴다가 이름으로 바뀌는 깜빡임 0).
  const { orgId } = useDashboardContext();
  const loaded = state && state !== 'not_found' ? state : null;
  const authorIds = useMemo(() => (loaded ? [
    ...loaded.versions.map((v) => v.created_by),
    ...loaded.threads.flatMap((th) => th.comments.map((c) => c.author_id)),
  ] : []), [loaded]);
  const names = useMemberNameFallback(orgId, loaded?.projectMembers ?? NO_MEMBERS, authorIds, !!loaded);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const membersPromise = projectId ? fetchJson<MemberRef[]>(`/api/members?project_id=${encodeURIComponent(projectId)}`) : Promise.resolve(null);
      const detail = await fetchJson<BeVisualArtifactDetail>(`/api/visual-artifacts/${artifactId}`);
      if (!detail) { if (!cancelled) setState('not_found'); return; }
      // story #4343 — 레일 · 버전 고르개 = 버전 목록 API 전부(예전엔 상세의 현재 버전 하나뿐이라 늘 한 줄).
      const { artifact, versions: [current] } = adaptArtifactDetail(detail);
      const [{ threads, versionSummaries }, pendingCanonicalizeVersion, specPins] = await Promise.all([
        loadArtifactThreadsAndVersions(artifactId, detail.nodes),
        loadPendingCanonicalizeVersion(artifactId),
        listSpecPins(artifactId),
      ]);
      const versions = mergeVersionSummaries(current, versionSummaries);
      void loadArtifactParent(artifact).then((p) => { if (!cancelled) setParent(p); }); // the small «parent › title» link; the screen is not held for it
      const members = await membersPromise;
      const projectMembers: Record<string, MemberRef> = Object.fromEntries((Array.isArray(members) ? members : []).map((m) => [m.id, m]));
      if (!cancelled) {
        setState({ artifact, versions, threads, nodes: detail.nodes, pendingCanonicalizeVersion, specPins, projectMembers });
      }
    })();
    return () => { cancelled = true; };
  }, [artifactId, projectId]);

  async function refreshThreads(nodes: ArtifactNode[]) {
    const threads = await loadArtifactThreads(artifactId, nodes);
    setState((cur) => (cur && cur !== 'not_found' ? { ...cur, threads } : cur));
  }

  async function handleResolve(nodes: ArtifactNode[], threadId: string) {
    await fetchJson(`/api/visual-artifacts/${artifactId}/comments/${threadId}/resolve`, { method: 'POST' });
    await refreshThreads(nodes);
  }

  async function handleReply(nodes: ArtifactNode[], threadId: string, body: string) {
    await fetchJson(`/api/visual-artifacts/${artifactId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: body, parent_id: threadId }),
    });
    await refreshThreads(nodes);
  }

  /** story #2725 — 새 좌표 스레드 생성. artifact-section.tsx의 handleCreateThread와 동형(같은
   * CREATE 엔드포인트 재사용, BE 신규 0). */
  async function handleCreateThread(nodes: ArtifactNode[], anchorXPercent: number, anchorYPercent: number, body: string): Promise<boolean> {
    const created = await fetchJson(`/api/visual-artifacts/${artifactId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: body, anchor_x: anchorXPercent, anchor_y: anchorYPercent }),
    });
    await refreshThreads(nodes);
    return created !== null;  // story #4370 — 성공일 때만 작성 칸 초안을 지운다
  }

  async function handleProposeCanonical(versionNumber: number) {
    await fetchJson(`/api/visual-artifacts/${artifactId}/versions/${versionNumber}/canonicalize`, { method: 'POST' });
    const pendingCanonicalizeVersion = await loadPendingCanonicalizeVersion(artifactId);
    setState((cur) => (cur && cur !== 'not_found' ? { ...cur, pendingCanonicalizeVersion } : cur));
  }

  // 4910 — 제목은 위 막대 한 곳. 받는 중 · 못 찾음에서도 위 막대 제목(h1)이 0개가 되지 않게 «산출물» 이름을 세운다(받으면 «산출물 / 제목»으로 바뀐다).
  if (state === null) {
    return (
      <PageFrame width="wide">
        <TopBarSlot title={<h1 className="text-sm font-medium">{t('galleryTitle')}</h1>} />
        <SkeletonGroup label={tc('loading')} className={cn('space-y-3 rounded-ds-panel border border-ds-line p-4', LAYER.panel)}>
          <Skeleton className="h-80 w-full" />
          <Skeleton variant="text" className="w-1/3" />
        </SkeletonGroup>
      </PageFrame>
    );
  }

  if (state === 'not_found') {
    return (
      <PageFrame width="wide">
        <TopBarSlot title={<h1 className="text-sm font-medium">{t('galleryTitle')}</h1>} />
        <div className={cn('rounded-ds-panel border border-ds-line', LAYER.panel)}>
          {/* 못 찾음에는 예전에도 돌아가는 길이 없었다(존재 비공개 — 새 길을 만들지 않는다). */}
          <EmptyState icon="image" title={t('detailNotFound')} />
        </div>
      </PageFrame>
    );
  }

  const { artifact, versions, threads, nodes, pendingCanonicalizeVersion, specPins } = state;

  return (
    <PageFrame width="wide" data-testid="artifact-detail">
      {/* 4910 — 위 막대: «산출물 / 제목»(앞 이름은 갤러리로 가는 링크 — 예전 본문 «돌아가기» 링크 자리). 제목이 유일한 h1. 폰은 앞 이름 글자를 줄이지 않고 제목만 말줄임. */}
      <TopBarSlot
        title={
          <div className="flex min-w-0 grow items-center">
            <Link href={flatHref('/artifacts')} className="mr-2.5 inline-flex min-h-ds-control touch:min-h-ds-touch touch:min-w-ds-touch shrink-0 items-center rounded-ds-control text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ds-action">{t('galleryTitle')}</Link>
            <span aria-hidden="true" className="mr-2.5 shrink-0 text-xs text-muted-foreground">/</span>
            <h1 className="min-w-0 truncate text-base font-[650] tracking-[-0.01em] text-foreground">{artifact.title}</h1>
          </div>
        }
      />
      {/* story 5065 — the way back to the chat line it was opened from, and the parent (story · goal · doc) as a small link: the artifact IS the screen, the parent is no longer where a press on it goes. Only what exists is drawn. */}
      <ArtifactContextRow backTo={backTo} parent={parent} />
      {/* story #4343(까디르) — 받은 버전 캐시가 버전 번호로만 키라, 산출물이 바뀌면 새로 마운트해 비운다(패널은 이미 key로 다시 마운트). */}
      <ArtifactViewer
        key={artifact.id}
        layout="page"
        artifact={artifact}
        versions={versions}
        memberMap={names.memberMap as Record<string, MemberRef>}
        loadVersion={(versionNumber) => loadArtifactVersion(artifactId, versionNumber)}
        threads={threads}
        nodes={nodes}
        specPins={specPins}
        onResolveThread={(threadId) => void handleResolve(nodes, threadId)}
        onReplyThread={(threadId, body) => void handleReply(nodes, threadId, body)}
        onCreateThread={(x, y, body) => handleCreateThread(nodes, x, y, body)}
        pendingCanonicalizeVersion={pendingCanonicalizeVersion}
        onProposeCanonical={(versionNumber) => void handleProposeCanonical(versionNumber)}
      />
    </PageFrame>
  );
}
