'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { RecruiterClient } from '@/app/(authenticated)/organization/workforce/recruiter/recruiter-client';
import { useDashboardContext } from '@/app/dashboard/dashboard-shell';
import { RecruitNoProject, recruitNoProjectState } from '@/components/agents/recruit-no-project';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Chip } from '@/components/ds/chip';
import { ConfirmDialog, Dialog, DialogContent, DialogTitle } from '@/components/ds/dialog';
import { EmptyState } from '@/components/ds/empty-state';
import { ErrorState } from '@/components/ds/error-state';
import { Icon } from '@/components/ds/icon';
import { IconButton } from '@/components/ds/icon-button';
import { ListRow } from '@/components/ds/list-row';
import { Tabs, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { RowName } from '@/components/shared/row-name';
import { useFlatHref } from '@/hooks/use-flat-href';
import { useIsBelowLg } from '@/hooks/use-mobile';
import { useOrgAdmin } from '@/hooks/use-org-admin';
import { readRetirePlan, retireAgent, setAgentActive } from '@/lib/agent-actions-client';
import { canManageAgentActivation, canRetireAgent } from '@/lib/agent-activation-rules';
import { shouldConfirmWindowClose, splitAgentsForWindow } from '@/lib/agents-window-rules';
import { agentRoleLabel } from '@/lib/org-role-label';
import { runtimeLabel } from '@/lib/runtime-capabilities';
import { memberRowLabels } from '@/lib/member-display';
import { cn } from '@/lib/utils';
import type { OrgAgentRow, OrgAgentsState } from './use-org-agents';

type WindowTab = 'list' | 'hire';

interface AgentsWindowProps {
  open: boolean;
  onClose: () => void;
  agents: OrgAgentRow[];
  state: OrgAgentsState;
  /** read the list again (after a switch-off · a delete · a hire) */
  onRefresh: () => Promise<void>;
  /** the person came back from the app (`?hire=1`): the window opens on «에이전트 추가» and the choices they had made come back */
  resume?: boolean;
  /** where a held-back link takes the person once they have chosen to leave (the router's push) */
  onNavigate?: (href: string) => void;
}

/**
 * story 5161 — the chat list's «에이전트» window: the organisation's agents (switched-on first, the switched-off folded), «에이전트 추가» (the recruiting wizard, put inside as it is), and — from a row's
 * detail — taking an agent out in two steps (switch off → delete). Wide: a window. Below lg (a phone): a full-screen sheet, «뒤로» = close. The list is for every member; adding · switching off · deleting
 * are the organisation admin's (the same rule the agents screen uses: lib/agent-activation-rules.ts).
 */
export function AgentsWindow({ open, onClose, agents, state, onRefresh, resume = false, onNavigate }: AgentsWindowProps) {
  const t = useTranslations('chats.agentsWindow');
  const ts = useTranslations('settings');
  const tc = useTranslations('common');
  const to = useTranslations('organization');
  const titleId = useId();
  const phone = useIsBelowLg();
  const flatHref = useFlatHref();
  const dashboardCtx = useDashboardContext();
  const { isAdmin } = useOrgAdmin();

  const [tab, setTab] = useState<WindowTab>(resume ? 'hire' : 'list');
  const [hireMounted, setHireMounted] = useState(resume);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [foldOpen, setFoldOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'info' | 'failed'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'deactivate' | 'retire'; id: string } | null>(null);
  const [openStories, setOpenStories] = useState<number | null>(null);
  const [planReady, setPlanReady] = useState(false); // the delete is asked only after the server's plan has answered (the count of open stories is shown first)
  const planSeq = useRef(0);
  const [busy, setBusy] = useState(false);
  const [keyConfirm, setKeyConfirm] = useState(false);
  const leaveHref = useRef<string | null>(null); // a link the person pressed while the key was uncopied: kept until they choose
  const keyStateRef = useRef({ keyShown: false, keyCopied: false });
  const onKeyState = useCallback((s: { keyShown: boolean; keyCopied: boolean }) => { keyStateRef.current = s; }, []);

  // a tab closed or reloaded with the key uncopied: the browser's own question (a back step inside the app is not caught)
  useEffect(() => {
    if (!open) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!shouldConfirmWindowClose(keyStateRef.current)) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [open]);

  const { active, inactive } = useMemo(() => splitAgentsForWindow(agents), [agents]);
  const listed = useMemo(() => [...active, ...inactive], [active, inactive]); // what the window shows: the server's own publisher is in neither group
  const rowLabels = useMemo(() => memberRowLabels(listed, tc, (a) => agentRoleLabel(a.role, to) ?? ''), [listed, tc, to]);
  const detail = detailId ? listed.find((a) => a.id === detailId) ?? null : null;
  const canManage = canManageAgentActivation(isAdmin);
  const hireTab: WindowTab = tab === 'hire' && isAdmin ? 'hire' : 'list';

  // the key a hire makes is shown once: closing before it is copied asks first (AC3)
  const requestClose = (): boolean => {
    if (shouldConfirmWindowClose(keyStateRef.current)) { leaveHref.current = null; setKeyConfirm(true); return false; }
    onClose();
    return true;
  };
  const askLeave = (href: string) => { leaveHref.current = href; setKeyConfirm(true); };

  const pickTab = (next: WindowTab) => {
    setTab(next);
    if (next === 'hire') setHireMounted(true);
    setDetailId(null);
    setNotice(null);
  };

  const askDeactivate = (id: string) => { setNotice(null); setConfirm({ kind: 'deactivate', id }); };
  const askRetire = async (id: string) => {
    setNotice(null);
    setOpenStories(null);
    setPlanReady(false);
    setConfirm({ kind: 'retire', id });
    const mine = ++planSeq.current; // an answer for an agent the person has since left never lands on the next one
    const n = await readRetirePlan(id); // the plan changes nothing; null = not readable (the server still refuses a busy agent)
    if (mine !== planSeq.current) return;
    setOpenStories(n);
    setPlanReady(true);
  };

  const switchOn = async (id: string) => {
    setBusy(true);
    setNotice(null);
    const ok = await setAgentActive(id, true);
    setNotice(ok ? { tone: 'info', text: ts('agentActivated') } : { tone: 'failed', text: ts('agentActionFailed') });
    if (ok) await onRefresh();
    setBusy(false);
  };

  const runConfirmed = async () => {
    if (!confirm) return;
    const { kind, id } = confirm;
    setBusy(true);
    setNotice(null);
    if (kind === 'deactivate') {
      const ok = await setAgentActive(id, false);
      setNotice(ok ? { tone: 'info', text: ts('agentDeactivated') } : { tone: 'failed', text: ts('agentActionFailed') });
      if (ok) await onRefresh();
    } else {
      const r = await retireAgent(id);
      if (r.ok) {
        setNotice({ tone: 'info', text: ts('agentRetired') });
        setDetailId(null); // the agent is gone from the list: back to it
        await onRefresh();
      } else {
        setNotice({ tone: 'failed', text: r.busy ? ts('agentRetireBusy') : ts('agentActionFailed') });
      }
    }
    setConfirm(null);
    setBusy(false);
  };

  const confirmTarget = confirm ? agents.find((a) => a.id === confirm.id) ?? null : null;

  // the second line says what tells the agents apart: WHICH runtime it is (Claude Code · Codex …); the role only when it is not the plain «member» every agent has
  const subLine = (a: OrgAgentRow) => [runtimeLabel(a.runtime_type), a.role === 'member' ? null : agentRoleLabel(a.role, to)].filter(Boolean).join(' · ');
  const listRef = useRef<HTMLDivElement | null>(null);
  const openRow = (id: string) => { setDetailId(id); setNotice(null); };
  // keyboard focus follows the view: the row that was pressed is replaced by the detail (focus goes to its first press); Back puts the focus on that row again
  // (or on the first row when the agent is gone — deleted)
  const shownDetail = useRef<string | null>(null);
  useEffect(() => {
    const was = shownDetail.current;
    shownDetail.current = detailId;
    if (detailId && !was) {
      document.querySelector<HTMLElement>('[data-testid="agents-window-detail"] button')?.focus();
    } else if (!detailId && was) {
      (document.querySelector<HTMLElement>(`[data-testid="agents-window-row-${was}"]`) ?? listRef.current?.querySelector<HTMLElement>('[data-agents-row]'))?.focus();
    }
  }, [detailId]);
  // the whole row is the press: Enter / Space opens it, the arrow keys walk the rows
  const onRowKey = (e: React.KeyboardEvent<HTMLElement>, id: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRow(id); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-agents-row]') ?? []);
    const at = rows.indexOf(e.currentTarget);
    const next = rows[at + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next) { e.preventDefault(); next.focus(); }
  };

  const row = (a: OrgAgentRow) => (
    <li key={a.id} className="border-b border-ds-line last:border-b-0">
      <ListRow
        title={<RowName label={rowLabels.get(a.id)} id={a.id} />}
        subtitle={subLine(a)}
        trailing={<Icon name="chevron_right" size="md" className="text-ds-ink-3" aria-hidden />}
        role="button"
        tabIndex={0}
        aria-label={t('detailOpenAria', { name: [rowLabels.get(a.id) ?? a.name, subLine(a)].filter(Boolean).join(' · ') })}
        data-agents-row=""
        data-testid={`agents-window-row-${a.id}`}
        className="cursor-pointer touch:min-h-ds-touch"
        onClick={() => openRow(a.id)}
        onKeyDown={(e) => onRowKey(e, a.id)}
      />
    </li>
  );

  const listPane = state === 'loading' ? (
    <p className="p-3 text-ds-body text-ds-ink-2" role="status" data-testid="agents-window-loading">{t('listLoading')}</p>
  ) : state === 'error' ? (
    <ErrorState description={t('listLoadFailed')} onRetry={() => void onRefresh()} data-testid="agents-window-error" />
  ) : listed.length === 0 ? (
    <EmptyState title={t('empty')} />
  ) : (
    <div className="flex flex-col gap-2" ref={listRef}>
      {active.length > 0 ? (
        <ul className="m-0 list-none rounded-ds-control border border-ds-line p-0" data-testid="agents-window-active">
          {active.map(row)}
        </ul>
      ) : null}
      {inactive.length > 0 ? (
        <div>
          <Button
            variant="quiet"
            aria-expanded={foldOpen}
            onClick={() => setFoldOpen((v) => !v)}
            iconStart={<Icon name={foldOpen ? 'expand_more' : 'chevron_right'} size="md" />}
            data-testid="agents-window-fold"
          >
            {t('inactiveFold', { count: inactive.length })}
          </Button>
          {foldOpen ? (
            <ul className="m-0 mt-1 list-none rounded-ds-control border border-ds-line p-0" data-testid="agents-window-inactive">
              {inactive.map(row)}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const detailPane = detail ? (
    <div className="flex flex-col gap-3" data-testid="agents-window-detail">
      <Button variant="quiet" className="w-fit" onClick={() => { setDetailId(null); setNotice(null); }} iconStart={<Icon name="arrow_back" size="md" />}>
        {t('backToList')}
      </Button>
      <div>
        <p className="text-ds-card-title font-semibold text-ds-ink"><RowName label={rowLabels.get(detail.id)} id={detail.id} /></p>
        <p className="text-ds-small text-ds-ink-3">{subLine(detail)}</p>
      </div>
      {canManage ? (
        <>
          <section className="flex items-start gap-3 border-t border-ds-line pt-3" data-testid="agents-window-step-one">
            <div className="min-w-0 flex-1">
              <p className="text-ds-body font-semibold text-ds-ink">{t('stepOneTitle')} <Chip>{t('reversibleChip')}</Chip></p>
              <p className="text-ds-small text-ds-ink-3">{t('stepOneBody')}</p>
            </div>
            {detail.is_active
              ? <Button variant="secondary" disabled={busy} onClick={() => askDeactivate(detail.id)} data-testid="agents-window-deactivate">{ts('deactivateAgent')}</Button>
              : <Button variant="secondary" disabled={busy} onClick={() => void switchOn(detail.id)} data-testid="agents-window-activate">{ts('activateAgent')}</Button>}
          </section>
          <section className="flex items-start gap-3 border-t border-ds-line pt-3" data-testid="agents-window-step-two">
            <div className="min-w-0 flex-1">
              <p className="text-ds-body font-semibold text-ds-ink">{t('stepTwoTitle')} <Chip tone="needs-hand">{t('irreversibleChip')}</Chip></p>
              <p className="text-ds-small text-ds-ink-3">{detail.is_active ? t('stepTwoLocked') : t('stepTwoBody')}</p>
            </div>
            {canRetireAgent(detail, isAdmin)
              ? <Button variant="danger" disabled={busy} onClick={() => void askRetire(detail.id)} data-testid="agents-window-retire">{ts('retireAgent')}</Button>
              : null}
          </section>
        </>
      ) : (
        <p className="border-t border-ds-line pt-3 text-ds-small text-ds-ink-3" data-testid="agents-window-admin-only">{t('adminOnlyNote')}</p>
      )}
    </div>
  ) : null;

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => { if (!o) requestClose(); }}>
        <DialogContent
          aria-labelledby={titleId}
          showCloseButton={!phone}
          data-testid="agents-window"
          data-phone={phone ? 'true' : 'false'}
          className={cn(
            // the list and one agent's detail are as tall as their content (up to the screen); the hire tab keeps the full height so the steps do not jump
            'flex max-h-[min(46rem,calc(100dvh-2rem))] flex-col gap-3 overflow-hidden sm:max-w-3xl',
            hireTab === 'hire' && 'h-[min(46rem,calc(100dvh-2rem))]',
            phone && 'top-0 left-0 h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0 rounded-none border-0 sm:max-w-none',
          )}
        >
          <div className="flex items-center gap-2">
            {phone ? <IconButton icon="arrow_back" label={t('back')} onClick={requestClose} data-testid="agents-window-back" /> : null}
            <DialogTitle id={titleId}>{t('title')}</DialogTitle>
          </div>
          {isAdmin ? (
            <Tabs value={hireTab} onValueChange={(v) => pickTab(v as WindowTab)} data-testid="agents-window-tabs">
              <TabsList aria-label={t('title')}>
                <TabsTrigger value="list" data-testid="agents-window-tab-list">{t('tabList')}</TabsTrigger>
                <TabsTrigger value="hire" data-testid="agents-window-tab-hire">{t('tabHire')}</TabsTrigger>
              </TabsList>
            </Tabs>
          ) : null}
          {notice ? <Banner tone={notice.tone}>{notice.text}</Banner> : null}
          {/* the hire tab has no bottom padding: its sticky «다음» row sticks to the scroll box's bottom edge, and a padding there would show a strip of cards under it */}
          <div className={cn('min-h-0 flex-1 overflow-y-auto', hireTab === 'hire' ? 'px-1 pt-1 pb-0' : 'p-1')} data-testid="agents-window-body">
            <div hidden={hireTab !== 'list'}>
              {detailPane ?? listPane}
              {hireTab === 'list' && !detail && isAdmin && state === 'ready' ? (
                <div className="pt-3">
                  <Button variant="primary" onClick={() => pickTab('hire')} iconStart={<Icon name="add" size="md" />} data-testid="agents-window-hire">{t('tabHire')}</Button>
                </div>
              ) : null}
              {!isAdmin && !detail && state === 'ready' ? <p className="pt-3 text-ds-small text-ds-ink-3">{t('adminOnlyNote')}</p> : null}
            </div>
            {hireMounted && isAdmin ? (
              <div hidden={hireTab !== 'hire'} data-testid="agents-window-hire-pane">
                {!dashboardCtx.projectId ? (
                  <RecruitNoProject state={recruitNoProjectState(dashboardCtx)} createHref={flatHref('/settings?tab=projects')} onRetry={() => window.location.reload()} />
                ) : (
                  <RecruiterClient
                    projectId={dashboardCtx.projectId}
                    orgId={dashboardCtx.orgId}
                    showTopBar={false}
                    inWindow
                    resume={resume}
                    onKeyState={onKeyState}
                    onLeaveAttempt={askLeave}
                    onExit={() => { setTab('list'); void onRefresh(); }}
                    onFinish={() => { void onRefresh(); return requestClose(); }}
                  />
                )}
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirm?.kind === 'deactivate'}
        onOpenChange={(o) => { if (!o && !busy) setConfirm(null); }}
        title={confirmTarget ? ts('deactivateAgentDialogTitle', { name: confirmTarget.name }) : ''}
        description={ts('deactivateAgentDialogBody')}
        confirmLabel={ts('deactivateAgentDialogConfirm')}
        cancelLabel={tc('cancel')}
        tone="danger"
        loading={busy}
        onConfirm={() => void runConfirmed()}
      />
      <ConfirmDialog
        open={confirm?.kind === 'retire'}
        onOpenChange={(o) => { if (!o && !busy) { planSeq.current += 1; setConfirm(null); } }}
        title={confirmTarget ? ts('retireAgentDialogTitle', { name: confirmTarget.name }) : ''}
        description={
          <>
            {ts('retireAgentDialogBody')}
            <span className="mt-2 block text-ds-ink" data-testid="agents-window-open-stories">
              {!planReady ? t('retirePlanLoading') : openStories === null ? t('retirePlanUnknown') : openStories > 0 ? ts('retireAgentOpenStories', { count: openStories }) : t('retirePlanNone')}
            </span>
          </>
        }
        confirmLabel={ts('retireAgentDialogConfirm')}
        cancelLabel={tc('cancel')}
        tone="danger"
        loading={busy || !planReady}
        onConfirm={() => void runConfirmed()}
      />
      <ConfirmDialog
        open={keyConfirm}
        onOpenChange={(o) => { setKeyConfirm(o); if (!o) leaveHref.current = null; }}
        title={t('closeKeyTitle')}
        description={t('closeKeyBody')}
        confirmLabel={t('closeKeyLeave')}
        cancelLabel={t('closeKeyStay')}
        tone="danger"
        onConfirm={() => { const to = leaveHref.current; leaveHref.current = null; setKeyConfirm(false); onClose(); if (to) onNavigate?.(to); }}
      />
    </>
  );
}
