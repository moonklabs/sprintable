'use client';

// story 5228 (③ · the screens of the main computer on a phone) — the STORIES of a project, in one screen that fits a cell of the phone's bottom menu: a project to choose (the bound one, or — for a pairing of the whole
// organization — the person's own from `GET /api/projects`), a status to filter by, a search, the list (`GET /api/stories?project_id=…`), and the reading view the chat already uses for a story card (`EntityPreviewModal`).
// What it writes: ONE thing, the status of a story (`PATCH /api/stories/{id}/status` — the endpoint that runs the state machine; the general PATCH leaves `status` out). No new story, no edit, no delete, no comment here.
// Every request is a row of the allow table (contracts/wp-gateway-allow-v1.json); a refusal says so in one line and offers to ask again. The cell draws only inside itself: no tab bar, no address, no frame of its own.
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { EmptyState } from '@/components/ds/empty-state';
import { IconButton } from '@/components/ds/icon-button';
import { useOpenRequest, type OpenRequest } from './open-request';
import { PairedSearchButton } from './search-context';
import { PairedProjects } from './projects-screen';
import { ErrorState } from '@/components/ds/error-state';
import { Input } from '@/components/ds/input';
import { ListRow } from '@/components/ds/list-row';
import { NativeSelect } from '@/components/ds/select';
import { EntityPreviewModal } from '@/components/chat/embed-card';
import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { SwitcherMenuFrame, SwitcherProjectGroup, SwitcherTrigger } from '@/components/nav/project-switcher-parts';
import { STORY_STATUS_STYLE } from '@/components/work-list/story-status-style';
import { cn } from '@/lib/utils';
import { fetchWithAuth } from '@/lib/db/client';
import { parseCursorMeta } from '@/lib/pagination';

// the board is its own chunk (the drag library is only needed there)
const StoriesBoard = lazy(() => import('./stories-board'));

interface ProjectEntry { id: string; name: string }
interface StoryEntry { id: string; title: string; status?: string; story_number?: number | null }
/** what the reading pane shows: a story by its id */
interface Shown { id: string; title: string | null }
type Load<T> = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; value: T };

const PAGE = 30;
/** the statuses the state machine knows, in the order of the work (the same list the shared schema has) */
export const STORY_STATUS_ORDER = ['backlog', 'ready-for-dev', 'in-progress', 'in-review', 'done'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KNOWN = new Set<string>(STORY_STATUS_ORDER);

export function PairedStories({ projectId, projectName }: { projectId: string | null; projectName: string | null }) {
  const t = useTranslations('chats');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const tBoard = useTranslations('board');
  const [view, setView] = useState<'list' | 'board'>('list'); // (the main window's pair of icons, list ↔ board; its own default follows the width — here the list stays the first sight)
  const [projects, setProjects] = useState<Load<ProjectEntry[]>>(projectId ? { state: 'ready', value: [{ id: projectId, name: projectName ?? '' }] } : { state: 'loading' });
  const [chosen, setChosen] = useState<string | null>(projectId);
  const [listing, setListing] = useState(false); // story 5237: the project list (name · words) is open in the cell — reached from the switcher's menu, as the main computer's switcher menu leads to the organization's settings
  const [asked, setAsked] = useState('');
  const [typed, setTyped] = useState('');
  const [status, setStatus] = useState('');
  const [stories, setStories] = useState<Load<StoryEntry[]>>({ state: 'loading' });
  const [next, setNext] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<Shown | null>(null);
  const [readKey, setReadKey] = useState(0); // (a new key makes the reading pane ask again: what was just changed is what it shows)
  const [moving, setMoving] = useState(false);
  const [said, setSaid] = useState<{ tone: 'failed' | 'note' | 'info'; text: string } | null>(null);
  const seq = useRef(0);
  const [refresh, setRefresh] = useState(0); // (a change that was written makes the list ask again — through the effect below, which always reads what is chosen NOW, never what was shown when the write began)
  const shown = useRef('');
  const wanted = useRef<Shown | null>(null); // (a result of the window's search, of ANOTHER project than the one shown: opened once the list has moved to that project)
  const chosenNow = useRef<string | null>(projectId);
  useLayoutEffect(() => { chosenNow.current = chosen; });
  // a story picked in the window's search opens in the reading pane (its project first, when it is not the one shown)
  const onOpenRequest = useCallback((r: OpenRequest) => {
    setListing(false);
    if (r.projectId !== chosenNow.current) { wanted.current = { id: r.id, title: r.title }; setChosen(r.projectId); setAsked(''); setTyped(''); setStatus(''); return; }
    setSaid(null); setOpen({ id: r.id, title: r.title });
  }, []);
  const statusWord = (v: string | undefined): string | null => {
    switch (v) {
      case 'backlog': return t('chatOnlyStoryStatusBacklog');
      case 'ready-for-dev': return t('chatOnlyStoryStatusReady');
      case 'in-progress': return t('chatOnlyStoryStatusInProgress');
      case 'in-review': return t('chatOnlyStoryStatusInReview');
      case 'done': return t('chatOnlyStoryStatusDone');
      default: return null; // (a value this screen does not know is not shown as it came)
    }
  };

  // a pairing of the whole organization has no project: the person's own are asked for (one read, no query)
  const askProjects = useCallback(async () => {
    setProjects({ state: 'loading' });
    try {
      const res = await fetchWithAuth('/api/projects');
      if (!res.ok) throw new Error(String(res.status));
      const list = ((await res.json()) as { data?: ProjectEntry[] }).data;
      if (!Array.isArray(list)) throw new Error('shape');
      const value = list.filter((p) => UUID.test(p.id));
      setProjects({ state: 'ready', value });
      setChosen((c) => c ?? value[0]?.id ?? null);
    } catch { setProjects({ state: 'failed' }); }
  }, []);
  useEffect(() => { if (projectId === null) void askProjects(); }, [projectId, askProjects]);

  const ask = useCallback(async (project: string, q: string, only: string, cursor: string | null) => {
    const mine = ++seq.current;
    if (!cursor) setStories({ state: 'loading' });
    try {
      const params = new URLSearchParams({ project_id: project, limit: String(PAGE) });
      if (q) params.set('q', q);
      if (only) params.set('status', only);
      if (cursor) params.set('cursor', cursor);
      const res = await fetchWithAuth(`/api/stories?${params.toString()}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { data?: StoryEntry[]; meta?: { hasMore?: boolean; nextCursor?: string | null } | null };
      if (!Array.isArray(body.data)) throw new Error('shape');
      if (mine !== seq.current) return; // a later question has taken its place
      const rows = body.data.filter((s) => typeof s.id === 'string' && UUID.test(s.id));
      setStories((was) => ({ state: 'ready', value: cursor && was.state === 'ready' ? [...was.value, ...rows] : rows }));
      const page = parseCursorMeta(body.meta, 'paired-stories');
      setMore(page.hasMore && page.nextCursor !== null);
      setNext(page.nextCursor);
    } catch { if (mine === seq.current) setStories({ state: 'failed' }); }
  }, []);
  useEffect(() => {
    if (!chosen) return;
    const key = `${chosen}\u0000${asked}\u0000${status}`;
    if (key !== shown.current) { shown.current = key; setOpen(wanted.current); wanted.current = null; setSaid(null); } // (another project · filter · search closes the reading pane; a refresh after a change does not)
    if (view === 'list') void ask(chosen, asked, status, null); // (the board asks for its own columns)
  }, [chosen, asked, status, refresh, ask, view]);

  useOpenRequest('story', onOpenRequest); // (after the effect above, which would otherwise close what this opens when the screen is first shown)

  const onSearch = (e: FormEvent) => { e.preventDefault(); setAsked(typed.trim()); };

  // the one write: a status. The state machine of the server judges it; a jump it does not like is told in one line (it is kept, as on the board)
  const move = async (story: Shown, to: string): Promise<boolean> => {
    if (!KNOWN.has(to) || moving) return false;
    setMoving(true); setSaid(null);
    try {
      const res = await fetchWithAuth(`/api/stories/${story.id}/status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: to }) });
      if (res.status === 403) { setSaid({ tone: 'failed', text: t('chatOnlyStoryStatusForbidden') }); return false; }
      if (!res.ok) { setSaid({ tone: 'failed', text: t('chatOnlyStoryStatusFailed') }); return false; }
      const json = (await res.json().catch(() => null)) as { data?: { violation?: unknown } } | null;
      setSaid(json?.data?.violation ? { tone: 'note', text: t('chatOnlyStoryStatusJump') } : { tone: 'info', text: t('chatOnlyStoryStatusSaved') });
      setReadKey((k) => k + 1);
      setRefresh((n) => n + 1);
      return true;
    } catch { setSaid({ tone: 'failed', text: t('chatOnlyStoryStatusFailed') }); return false; } finally { setMoving(false); }
  };

  if (projects.state === 'failed') {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-4"><ErrorState title={t('chatOnlyDocsProjectsFailed')} onRetry={() => { void askProjects(); }} data-testid="paired-stories-projects-failed" /></div>;
  }
  if (projects.state === 'loading') return null;
  if (projects.value.length === 0 || !chosen) {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-4" data-testid="paired-stories-no-projects"><EmptyState title={t('chatOnlyDocsNoProjects')} /></div>;
  }

  if (listing) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="paired-stories-listing">
        <div className="p-2"><Button type="button" variant="secondary" onClick={() => setListing(false)} data-testid="paired-stories-listing-back">{t('chatOnlyStoriesList')}</Button></div>
        <PairedProjects
          projectId={chosen}
          onPick={(p) => {
            setProjects((was) => (was.state === 'ready' && !was.value.some((x) => x.id === p.id) ? { state: 'ready', value: [...was.value, { id: p.id, name: p.name }] } : was));
            setChosen(p.id); setAsked(''); setTyped(''); setStatus(''); setListing(false);
          }}
        />
      </div>
    );
  }

  const switcher = (
        <DropdownMenu>
          <SwitcherTrigger projectName={projects.value.find((p) => p.id === chosen)?.name ?? ''} aria-label={t('chatOnlyDocsProject')} data-testid="paired-stories-project" />
          <SwitcherMenuFrame>
            <SwitcherProjectGroup
              projects={projects.value.map((p) => ({ projectId: p.id, projectName: p.name }))}
              currentProjectId={chosen}
              labels={{ loading: tCommon('loading'), orgSettings: tNav('switcherOrgSettingsAria'), newProject: tNav('switcherNewProject') }}
              onPick={(id) => { setChosen(id); setAsked(''); setTyped(''); setStatus(''); }}
            />
            <DropdownMenuSeparator />
            <DropdownMenuItem className="pl-5" onClick={() => setListing(true)} data-testid="paired-stories-projects-list"><span className="text-sm">{t('chatOnlyProjectsList')}</span></DropdownMenuItem>
          </SwitcherMenuFrame>
        </DropdownMenu>
  );
  const toggle = (
    <div role="group" aria-label={tBoard('boardViewLabel')} className="flex shrink-0 items-center" data-testid="paired-stories-view">
      <IconButton icon="grid_view" label={tBoard('boardViewLabel')} aria-pressed={view === 'board'} onClick={() => setView('board')} className={view === 'board' ? 'bg-ds-surface-soft text-ds-ink' : undefined} data-testid="paired-stories-view-board" />
      <IconButton icon="view_list" label={tBoard('listViewLabel')} aria-pressed={view === 'list'} onClick={() => setView('list')} className={view === 'list' ? 'bg-ds-surface-soft text-ds-ink' : undefined} data-testid="paired-stories-view-list" />
    </div>
  );
  const reading = (always: boolean) => (
      <section aria-label={t('chatOnlyStoriesReading')} className={`${open ? 'flex' : always ? 'hidden' : 'hidden lg:flex'} min-h-0 min-w-0 flex-1 flex-col`} data-testid="paired-stories-reading">
        {open ? (
          <>
            <div className="flex flex-wrap items-center gap-2 p-2">
              <span className={always ? '' : 'lg:hidden'}><Button type="button" variant="secondary" onClick={() => setOpen(null)} data-testid="paired-stories-back">{t('chatOnlyDocsBack')}</Button></span>
              <NativeSelect aria-label={t('chatOnlyStoryStatusChange')} value="" disabled={moving} onChange={(e) => { void move(open, e.target.value); }} data-testid="paired-stories-move">
                <option value="">{t('chatOnlyStoryStatusChange')}</option>
                {STORY_STATUS_ORDER.map((s) => <option key={s} value={s}>{statusWord(s)}</option>)}
              </NativeSelect>
            </div>
            {said ? <div className="px-2" data-testid="paired-stories-said"><Banner tone={said.tone}>{said.text}</Banner></div> : null}
            <EntityPreviewModal key={`${open.id}:${readKey}`} entityType="story" entityId={open.id} title={open.title} status={null} href={null} onClose={() => setOpen(null)} embedded closeOnWideOnly />
          </>
        ) : <EmptyState title={t('chatOnlyStoriesPick')} className="hidden lg:flex" />}
      </section>
  );

  const board = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="paired-stories">
      <div className={`${open ? 'hidden' : 'flex'} flex-col gap-2 p-3`}>
        <div className="flex items-center gap-2"><div className="min-w-0 flex-1">{switcher}</div>{toggle}<PairedSearchButton /></div>
        <form role="search" onSubmit={onSearch} className="flex gap-2">
          <Input type="search" aria-label={t('chatOnlyStoriesSearch')} placeholder={t('chatOnlyStoriesSearch')} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="paired-stories-search" />
          <Button type="submit" variant="secondary">{t('chatOnlyDocsSearchGo')}</Button>
        </form>
      </div>
      {open || !said ? null : <div className="px-3 pb-2" data-testid="paired-stories-said"><Banner tone={said.tone}>{said.text}</Banner></div>}
      {open ? null : (
        <Suspense fallback={null}>
          <StoriesBoard projectId={chosen} query={asked} statuses={STORY_STATUS_ORDER} statusWord={statusWord} refreshKey={refresh} onOpen={(st) => { setSaid(null); setOpen(st); }} onMove={(st, to) => move(st, to)} />
        </Suspense>
      )}
      {reading(true)}
    </div>
  );

  if (view === 'board') return board;
  return (
    <div className="flex min-h-0 min-w-0 flex-1" data-testid="paired-stories">
      {/* on a phone the reading view takes the screen and «목록으로» is the way back; from lg up the list stays beside it */}
      <section aria-label={t('chatOnlyStoriesList')} className={`${open ? 'hidden lg:flex' : 'flex'} min-h-0 w-full min-w-0 flex-col gap-2 p-3 lg:w-80 lg:shrink-0 lg:border-r lg:border-ds-line`}>
        {/* the project: the web's project switcher, its seen parts (components/nav/project-switcher-parts.tsx — the list column's switcher draws the same ones); the lines are the person's own (GET /api/projects), a press chooses
            the project WHOSE stories this cell shows (the project the window is connected to does not change). No organization name, settings gear, «새 프로젝트», other organization or «새 조직» is given, so none is drawn. */}
        <div className="flex items-center gap-2"><div className="min-w-0 flex-1">{switcher}</div>{toggle}<PairedSearchButton /></div>
        <NativeSelect aria-label={t('chatOnlyStoriesStatusFilter')} value={status} onChange={(e) => setStatus(e.target.value)} data-testid="paired-stories-filter">
          <option value="">{t('chatOnlyStoriesStatusAll')}</option>
          {STORY_STATUS_ORDER.map((s) => <option key={s} value={s}>{statusWord(s)}</option>)}
        </NativeSelect>
        <form role="search" onSubmit={onSearch} className="flex gap-2">
          <Input type="search" aria-label={t('chatOnlyStoriesSearch')} placeholder={t('chatOnlyStoriesSearch')} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="paired-stories-search" />
          <Button type="submit" variant="secondary">{t('chatOnlyDocsSearchGo')}</Button>
        </form>
        <div className="focus-inset min-h-0 flex-1 overflow-y-auto" data-testid="paired-stories-list">
          {stories.state === 'loading' ? null : stories.state === 'failed' ? (
            <ErrorState title={t('chatOnlyStoriesFailed')} onRetry={() => { void ask(chosen, asked, status, null); }} data-testid="paired-stories-failed" />
          ) : stories.value.length === 0 ? (
            <div data-testid="paired-stories-empty"><EmptyState size="inline" title={asked || status ? t('chatOnlyStoriesNoMatch') : t('chatOnlyStoriesEmpty')} /></div>
          ) : (
            <>
              <ul className="m-0 list-none p-0">
                {stories.value.map((s) => {
                  const label = statusWord(s.status);
                  return (
                    <li key={s.id}>
                      <ListRow
                        onPress={() => { setSaid(null); setOpen({ id: s.id, title: s.title }); }}
                        selected={open?.id === s.id}
                        aria-pressed={open?.id === s.id}
                        title={s.title || t('chatOnlyDocsUntitled')}
                        subtitle={s.story_number != null ? String(s.story_number) : undefined}
                        trailing={label ? <span className={cn('text-ds-small', STORY_STATUS_STYLE[s.status ?? ''] ?? 'text-ds-ink-3')} data-testid="paired-stories-row-status">{label}</span> : null}
                        data-testid="paired-stories-row"
                      />
                    </li>
                  );
                })}
              </ul>
              {more && next ? <Button type="button" variant="secondary" onClick={() => { void ask(chosen, asked, status, next); }} data-testid="paired-stories-more">{t('chatOnlyDocsMore')}</Button> : null}
            </>
          )}
        </div>
      </section>
      {reading(false)}
    </div>
  );
}
