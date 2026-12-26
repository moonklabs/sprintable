'use client';

// story 5228 (AC2 · AC6) — the documents of a second computer / a phone, READ ONLY. One screen: a project to choose (the bound one, or — for a pairing of the whole organization — the person's own projects from
// `GET /api/projects`), a search, the list (`GET /api/docs?project_id=…`) and the reading view the chat already uses for a document (`EntityPreviewModal`, which asks the preview and the document of that project).
// What it writes (story 5228 AC7): a document's title and Markdown text (`doc-edit.tsx` → `PATCH /api/docs/{id}`) and a new document (`POST /api/docs`: a title in the project shown). No reorder, no share, no delete,
// no comment. Every request is a row of the allow table (contracts/wp-gateway-allow-v1.json); a refusal says so in one line and offers to ask again.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { EmptyState } from '@/components/ds/empty-state';
import { ErrorState } from '@/components/ds/error-state';
import { Input } from '@/components/ds/input';
import { NativeSelect } from '@/components/ds/select';
import { EntityPreviewModal } from '@/components/chat/embed-card';
import { fetchWithAuth } from '@/lib/db/client';
import { parseCursorMeta } from '@/lib/pagination';
import { ChatOnlyDocOpenProvider } from '@/lib/chat-only-screen';
import { claimLinks } from './link-claims';
import { useOpenRequest, type OpenRequest } from './open-request';
import { PairedSearchButton } from './search-context';
import { DocEdit, DOC_BODY_MAX, bodyBytes } from './doc-edit';
import { useWhenShownAgain } from './shown-again';

interface ProjectEntry { id: string; name: string }
interface DocEntry { id: string; title: string; slug: string; is_folder?: boolean; updated_at?: string }
/** what the reading pane shows: a document by its id — or by its slug, when a link in a body named it (the preview takes either) */
interface Shown { id: string; title: string | null }
type Load<T> = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; value: T };

const PAGE = 30;
// a link in a body to another document: `/{workspace}/{project}/docs/{slug}[/view]` or the flat `/docs/{slug}[/view]`; any other address leads to a screen this window does not have
const DOC_LINK = /^\/(?:[^/]+\/[^/]+\/)?docs\/([^/]+?)(?:\/view|\/edit)?\/?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function PairedDocs({ projectId, projectName }: { projectId: string | null; projectName: string | null }) {
  const t = useTranslations('chats');
  const [projects, setProjects] = useState<Load<ProjectEntry[]>>(projectId ? { state: 'ready', value: [{ id: projectId, name: projectName ?? '' }] } : { state: 'loading' });
  const [chosen, setChosen] = useState<string | null>(projectId);
  const [asked, setAsked] = useState('');
  const [typed, setTyped] = useState('');
  const [docs, setDocs] = useState<Load<DocEntry[]>>({ state: 'loading' });
  const [next, setNext] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<Shown | null>(null);
  const [editing, setEditing] = useState(false);
  const [readKey, setReadKey] = useState(0); // (a new key makes the reading pane ask again: what was just saved is what it shows)
  const [making, setMaking] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSaid, setNewSaid] = useState<string | null>(null);
  const seq = useRef(0);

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

  const seen = useRef<Map<string, string>>(new Map()); // the `updated_at` of each row of the first page, as the list last said it
  const names = useRef<Map<string, string>>(new Map()); // the title of each row of the first page, as the list last said it (the reading pane's heading is the list's word, not its own)
  const paging = useRef(0); // «more» questions that are on their way (a quiet read does not start over them: both share `seq`)
  const deep = useRef(false); // more than the first page of the list is loaded (counted on the pages, not on the rows: folders are left out of the rows)
  /**
   * `quiet` = a read again of a screen that is already shown: no «loading», and a failed read leaves the list as it was. `'peek'` = the person has loaded more pages than the first: the first page is read only to see which documents changed —
   * the list (its rows · its «more» · its place) is not touched.
   */
  const ask = useCallback(async (project: string, q: string, cursor: string | null, quiet: false | 'show' | 'peek' = false): Promise<Map<string, string> | null> => {
    const mine = ++seq.current;
    if (cursor) paging.current += 1;
    if (!cursor && !quiet) { deep.current = false; setDocs({ state: 'loading' }); } // (a first page asked for on its own: nothing deeper is loaded any more)
    try {
      const params = new URLSearchParams({ project_id: project, limit: String(PAGE) });
      if (q) params.set('q', q);
      if (cursor) params.set('cursor', cursor);
      const res = await fetchWithAuth(`/api/docs?${params.toString()}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { data?: DocEntry[]; meta?: { hasMore?: boolean; nextCursor?: string | null } | null };
      if (!Array.isArray(body.data)) throw new Error('shape');
      if (mine !== seq.current) return null; // a later question has taken its place
      const rows = body.data.filter((d) => !d.is_folder);
      const was = new Map(seen.current);
      const fresh = rows.flatMap((d) => (typeof d.updated_at === 'string' ? [[d.id, d.updated_at] as [string, string]] : []));
      if (!cursor) { seen.current = new Map(fresh); names.current = new Map(rows.flatMap((d) => (typeof d.title === 'string' ? [[d.id, d.title] as [string, string]] : []))); } // (the first page's membership is replaced: a document that is no longer on it is no longer «known»)
      if (quiet === 'peek') return was;
      deep.current = cursor !== null;
      setDocs((had) => ({ state: 'ready', value: cursor && had.state === 'ready' ? [...had.value, ...rows] : rows }));
      const page = parseCursorMeta(body.meta, 'paired-docs');
      setMore(page.hasMore && page.nextCursor !== null);
      setNext(page.nextCursor);
      return was;
    } catch { if (mine === seq.current && !quiet) setDocs({ state: 'failed' }); return null; }
    finally { if (cursor) paging.current -= 1; }
  }, []);
  const wanted = useRef<Shown | null>(null); // (a result of the window's search, of ANOTHER project than the one shown: opened once the list has moved to that project)
  useEffect(() => {
    if (!chosen) return;
    setOpen(wanted.current); setEditing(false); wanted.current = null;
    void ask(chosen, asked, null);
  }, [chosen, asked, ask]);

  // a link to a document in a body, and a chip of a document in a body, open in this pane
  const openDoc = useCallback((idOrSlug: string, title: string | null) => { setEditing(false); setOpen({ id: idOrSlug, title }); }, []);
  // a document picked in the window's search opens in this pane (its project first, when it is not the one shown)
  const onOpenRequest = useCallback((r: OpenRequest) => {
    if (r.projectId !== now.current.chosen) { wanted.current = { id: r.id, title: r.title }; setChosen(r.projectId); setAsked(''); setTyped(''); return; }
    openDoc(r.id, r.title);
  }, [openDoc]);
  useOpenRequest('doc', onOpenRequest);
  useEffect(() => claimLinks((u) => {
    const slug = DOC_LINK.exec(u.pathname)?.[1];
    if (!slug) return false;
    let name: string;
    try { name = decodeURIComponent(slug); } catch { return false; } // (a malformed escape is no document: the link gets the one «open it on the main computer» line)
    openDoc(name, null);
    return true;
  }), [openDoc]);

  // story 5228 (AC7 «다른 기기에 바로 보인다»): shown again → the list is read again (quietly), and so is the document that is open in the reading pane when the list says it changed (or does not know it). While the editor is open it
  // reads for itself (and never over unsaved words); nothing here pushes: another device's save is seen at the next time this window is looked at.
  const now = useRef({ chosen, asked, open, editing, ready: false });
  useLayoutEffect(() => { now.current = { chosen, asked, open, editing, ready: docs.state === 'ready' }; }); // (layout: before any answer that arrives after this render can look at it)
  useWhenShownAgain(() => {
    const at = now.current;
    if (!at.chosen || at.editing || !at.ready || paging.current > 0 || projects.state !== 'ready') return; // (a list that is still loading or failed is the person's own «again» to press, not a quiet read's)
    const shown = at.open;
    void ask(at.chosen, at.asked, null, deep.current ? 'peek' : 'show').then((was) => {
      const cur = now.current;
      // (what is shown NOW decides: choosing another project or search closes the document, opening another replaces it — then this answer is no business of the pane)
      if (!shown || !was || cur.open?.id !== shown.id) return;
      const before = was.get(shown.id); const after = seen.current.get(shown.id);
      if (before === undefined || after === undefined || before !== after) {
        const name = names.current.get(shown.id); // (renamed elsewhere: the heading follows)
        if (name !== undefined) setOpen((o) => (o && o.id === shown.id && o.title !== name ? { ...o, title: name } : o));
        setReadKey((k) => k + 1);
      }
    });
  });

  const onSearch = (e: FormEvent) => { e.preventDefault(); setAsked(typed.trim()); };

  // a new document: a title in the project shown (the main computer fills in the rest; the server judges who may create where)
  const makeDoc = async (e: FormEvent) => {
    e.preventDefault();
    const name = newTitle.trim();
    if (!name || !chosen) return;
    setNewSaid(null);
    const body = { project_id: chosen, title: name, content: '' };
    if (bodyBytes(body) > DOC_BODY_MAX) { setNewSaid(t('chatOnlyDocNewTooLong')); return; } // (the row's cap, counted on the JSON that would be sent)
    try {
      const res = await fetchWithAuth('/api/docs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 403) { setNewSaid(t('chatOnlyDocNewForbidden')); return; }
      if (res.status === 409) { setNewSaid(t('chatOnlyDocNewTaken')); return; }
      if (!res.ok) { setNewSaid(t('chatOnlyDocNewFailed')); return; }
      const made = ((await res.json()) as { data?: { id?: unknown } }).data;
      if (!made || typeof made.id !== 'string') { setNewSaid(t('chatOnlyDocNewFailed')); return; }
      setMaking(false); setNewTitle('');
      void ask(chosen, asked, null);
      setOpen({ id: made.id, title: name }); setEditing(true);
    } catch { setNewSaid(t('chatOnlyDocNewFailed')); }
  };

  if (projects.state === 'failed') {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-4"><ErrorState title={t('chatOnlyDocsProjectsFailed')} onRetry={() => { void askProjects(); }} data-testid="paired-docs-projects-failed" /></div>;
  }
  if (projects.state === 'loading') return null;
  if (projects.value.length === 0 || !chosen) {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-4" data-testid="paired-docs-no-projects"><EmptyState title={t('chatOnlyDocsNoProjects')} /></div>;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1" data-testid="paired-docs">
      {/* on a phone the reading view takes the screen and «목록으로» is the way back (the pane's ✕ is for the wide screen); from lg up the list stays beside it */}
      <section aria-label={t('chatOnlyDocsList')} className={`${open ? 'hidden lg:flex' : 'flex'} min-h-0 w-full min-w-0 flex-col gap-2 p-3 lg:w-80 lg:shrink-0 lg:border-r lg:border-ds-line`}>
        <div className="flex items-center gap-2"><div className="min-w-0 flex-1">
        {projects.value.length > 1 ? (
          <NativeSelect aria-label={t('chatOnlyDocsProject')} value={chosen} onChange={(e) => { setChosen(e.target.value); setAsked(''); setTyped(''); }} data-testid="paired-docs-project">
            {projects.value.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </NativeSelect>
        ) : <p className="m-0 truncate text-ds-small text-ds-ink-2" data-testid="paired-docs-project-name">{projects.value[0]!.name}</p>}
        </div><PairedSearchButton /></div>
        {making ? (
          <form onSubmit={(e) => { void makeDoc(e); }} className="flex flex-col gap-2" data-testid="paired-docs-new-form">
            <Input aria-label={t('chatOnlyDocNewTitle')} placeholder={t('chatOnlyDocNewTitle')} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} autoFocus data-testid="paired-docs-new-title" />
            {newSaid ? <div data-testid="paired-docs-new-said"><Banner tone="failed">{newSaid}</Banner></div> : null}
            <div className="flex gap-2">
              <Button type="submit" variant="primary" disabled={newTitle.trim() === ''} data-testid="paired-docs-new-make">{t('chatOnlyDocNewMake')}</Button>
              <Button type="button" variant="quiet" onClick={() => { setMaking(false); setNewTitle(''); setNewSaid(null); }}>{t('chatOnlyDocNewCancel')}</Button>
            </div>
          </form>
        ) : <div><Button type="button" variant="secondary" onClick={() => setMaking(true)} data-testid="paired-docs-new">{t('chatOnlyDocNew')}</Button></div>}
        <form role="search" onSubmit={onSearch} className="flex gap-2">
          <Input type="search" aria-label={t('chatOnlyDocsSearch')} placeholder={t('chatOnlyDocsSearch')} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="paired-docs-search" />
          <Button type="submit" variant="secondary">{t('chatOnlyDocsSearchGo')}</Button>
        </form>
        <div className="focus-inset min-h-0 flex-1 overflow-y-auto" data-testid="paired-docs-list">
          {docs.state === 'loading' ? null : docs.state === 'failed' ? (
            <ErrorState title={t('chatOnlyDocsFailed')} onRetry={() => { void ask(chosen, asked, null); }} data-testid="paired-docs-failed" />
          ) : docs.value.length === 0 ? (
            <div data-testid="paired-docs-empty"><EmptyState size="inline" title={asked ? t('chatOnlyDocsNoMatch') : t('chatOnlyDocsEmpty')} /></div>
          ) : (
            <>
              <ul className="m-0 list-none p-0">
                {docs.value.map((d) => (
                  <li key={d.id}>
                    <Button type="button" variant={open?.id === d.id ? 'secondary' : 'quiet'} aria-current={open?.id === d.id ? 'true' : undefined} onClick={() => openDoc(d.id, d.title)} data-testid="paired-docs-row" className="w-full justify-start focus-visible:ring-inset">
                      <span title={d.title} className="min-w-0 truncate">{d.title || t('chatOnlyDocsUntitled')}</span>
                    </Button>
                  </li>
                ))}
              </ul>
              {more && next ? <Button type="button" variant="secondary" onClick={() => { void ask(chosen, asked, next); }} data-testid="paired-docs-more">{t('chatOnlyDocsMore')}</Button> : null}
            </>
          )}
        </div>
      </section>
      <section aria-label={t('chatOnlyDocsReading')} className={`${open ? 'flex' : 'hidden lg:flex'} min-h-0 min-w-0 flex-1 flex-col`} data-testid="paired-docs-reading">
        {open ? (
          editing ? (
            <>
              <div className="p-2 lg:hidden"><Button type="button" variant="secondary" onClick={() => { setEditing(false); setOpen(null); }} data-testid="paired-docs-back">{t('chatOnlyDocsBack')}</Button></div>
              <DocEdit key={open.id} docRef={open.id} boundProjectId={projectId} onDone={(saved) => { setEditing(false); setReadKey((k) => k + 1); if (saved) { const id = open.id; setOpen((o) => (o && o.title !== saved.title ? { ...o, title: saved.title } : o)); names.current.set(id, saved.title); setDocs((d) => (d.state === 'ready' ? { ...d, value: d.value.map((r) => (r.id === id ? { ...r, title: saved.title } : r)) } : d)); /* (the list row follows from what is held: no read that could cancel a «more» page on its way) */ } }} />
            </>
          ) : (
            <ChatOnlyDocOpenProvider value={openDoc}>
              <div className="flex gap-2 p-2">
                <span className="lg:hidden"><Button type="button" variant="secondary" onClick={() => setOpen(null)} data-testid="paired-docs-back">{t('chatOnlyDocsBack')}</Button></span>
                <Button type="button" variant="secondary" onClick={() => setEditing(true)} data-testid="paired-docs-edit">{t('chatOnlyDocEdit')}</Button>
              </div>
              <EntityPreviewModal key={`${open.id}:${readKey}`} entityType="doc" entityId={open.id} title={open.title} status={null} href={null} onClose={() => setOpen(null)} embedded closeOnWideOnly />
            </ChatOnlyDocOpenProvider>
          )
        ) : <EmptyState title={t('chatOnlyDocsPick')} className="hidden lg:flex" />}
      </section>
    </div>
  );
}
