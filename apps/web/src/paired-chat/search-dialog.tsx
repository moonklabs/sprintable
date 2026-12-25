'use client';

// story 5228 (search) — the search of a second computer / a phone: ONE box that finds documents and stories of a project (the web's ⌘K palette without its pages, actions, accounts and notifications: those are
// not carried). It asks only what the two screens ask — `GET /api/docs?project_id&q&limit` and `GET /api/stories?project_id&q&limit` (rows of the allow table) — and a press on a result asks that screen to
// open it (open-request.ts). A pairing of the whole organization has no project: the person's own are asked for (`GET /api/projects`) and one is chosen here.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ds/dialog';
import { EmptyState } from '@/components/ds/empty-state';
import { ErrorState } from '@/components/ds/error-state';
import { Input } from '@/components/ds/input';
import { ListRow } from '@/components/ds/list-row';
import { NativeSelect } from '@/components/ds/select';
import { fetchWithAuth } from '@/lib/db/client';
import { requestOpen, type OpenKind } from './open-request';

interface ProjectEntry { id: string; name: string }
interface DocHit { id: string; title: string; slug: string; is_folder?: boolean }
interface StoryHit { id: string; title: string; story_number?: number | null }
type Found = { state: 'idle' } | { state: 'loading' } | { state: 'failed' } | { state: 'ready'; docs: DocHit[]; stories: StoryHit[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHOWN = 5;
const WAIT_MS = 300;

export interface PairedSearchProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** the project the window is paired with (null = the whole organization: the person's own are asked for) */
  projectId: string | null;
  projectName: string | null;
  /** which kinds this window has a screen for (a kind with no screen is not searched) */
  kinds: { doc: boolean; story: boolean };
  /** the result was chosen: the window brings the screen of that kind to the front */
  onPick: (kind: OpenKind) => void;
}

export function PairedSearch({ open, onOpenChange, projectId, projectName, kinds, onPick }: PairedSearchProps) {
  const t = useTranslations('chats');
  const [typed, setTyped] = useState('');
  const [projects, setProjects] = useState<ProjectEntry[] | 'failed' | null>(projectId ? [{ id: projectId, name: projectName ?? '' }] : null);
  const [chosen, setChosen] = useState<string | null>(projectId);
  const [found, setFound] = useState<Found>({ state: 'idle' });
  const [again, setAgain] = useState(0);
  const seq = useRef(0);

  // a whole-organization pairing: the person's own projects, asked for once when the search is first opened
  useEffect(() => {
    if (!open || projectId !== null || projects !== null) return undefined;
    let alive = true;
    void (async () => {
      try {
        const res = await fetchWithAuth('/api/projects');
        if (!res.ok) throw new Error(String(res.status));
        const list = ((await res.json()) as { data?: ProjectEntry[] }).data;
        if (!Array.isArray(list)) throw new Error('shape');
        const value = list.filter((p) => UUID.test(p.id));
        if (!alive) return;
        setProjects(value); setChosen((c) => c ?? value[0]?.id ?? null);
      } catch { if (alive) setProjects('failed'); } // (a failed read is not «no projects»: it offers to ask again)
    })();
    return () => { alive = false; };
  }, [open, projectId, projects]);

  const q = typed.trim();
  useEffect(() => {
    const mine = ++seq.current;
    if (!open || !q || !chosen || !UUID.test(chosen)) { setFound({ state: 'idle' }); return undefined; } // (the project that is asked about is a real id)
    setFound({ state: 'loading' });
    const timer = setTimeout(async () => {
      const ask = async <T,>(path: string): Promise<T[]> => {
        const res = await fetchWithAuth(`${path}?${new URLSearchParams({ project_id: chosen, q, limit: String(SHOWN) }).toString()}`);
        if (!res.ok) throw new Error(String(res.status));
        const rows = ((await res.json()) as { data?: T[] }).data;
        if (!Array.isArray(rows)) throw new Error('shape');
        return rows.filter((r) => typeof (r as { id?: unknown }).id === 'string');
      };
      try {
        const [docs, stories] = await Promise.all([kinds.doc ? ask<DocHit>('/api/docs') : Promise.resolve([] as DocHit[]), kinds.story ? ask<StoryHit>('/api/stories') : Promise.resolve([] as StoryHit[])]);
        if (mine === seq.current) setFound({ state: 'ready', docs: docs.filter((d) => !d.is_folder && UUID.test(d.id)), stories: stories.filter((s) => UUID.test(s.id)) });
      } catch { if (mine === seq.current) setFound({ state: 'failed' }); }
    }, WAIT_MS);
    return () => clearTimeout(timer);
  }, [open, q, chosen, kinds.doc, kinds.story, again]);

  const close = useCallback((next: boolean) => {
    if (!next) { setTyped(''); setFound({ state: 'idle' }); }
    onOpenChange(next);
  }, [onOpenChange]);

  const pick = (kind: OpenKind, id: string, title: string) => {
    if (!chosen) return;
    requestOpen({ kind, id, title, projectId: chosen });
    close(false);
    onPick(kind);
  };

  const none = found.state === 'ready' && found.docs.length === 0 && found.stories.length === 0;
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent aria-label={t('chatOnlySearchTitle')} className="max-w-lg" data-testid="paired-search">
        <DialogHeader><DialogTitle>{t('chatOnlySearchTitle')}</DialogTitle></DialogHeader>
        {Array.isArray(projects) && projects.length > 1 ? (
          <NativeSelect aria-label={t('chatOnlyDocsProject')} value={chosen ?? ''} onChange={(e) => setChosen(e.target.value)} data-testid="paired-search-project">
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </NativeSelect>
        ) : null}
        <Input type="search" autoFocus aria-label={t('chatOnlySearchTitle')} placeholder={t('chatOnlySearchPlaceholder')} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="paired-search-input" />
        <div className="focus-inset flex max-h-[60dvh] min-h-0 flex-col gap-2 overflow-y-auto" aria-live="polite" data-testid="paired-search-results">
          {projects === 'failed' ? <ErrorState title={t('chatOnlyDocsProjectsFailed')} onRetry={() => setProjects(null)} data-testid="paired-search-projects-failed" /> : null}
          {Array.isArray(projects) && projects.length === 0 ? <div data-testid="paired-search-no-projects"><EmptyState size="inline" title={t('chatOnlyDocsNoProjects')} /></div> : null}
          {found.state === 'failed' ? <ErrorState title={t('chatOnlySearchFailed')} onRetry={() => setAgain((n) => n + 1)} data-testid="paired-search-failed" /> : null}
          {none ? <div data-testid="paired-search-none"><EmptyState size="inline" title={t('chatOnlySearchNone')} /></div> : null}
          {found.state === 'ready' && found.docs.length > 0 ? (
            <section aria-label={t('chatOnlySearchDocs')} data-testid="paired-search-docs">
              <h3 className="m-0 px-2 text-ds-small font-semibold text-ds-ink-3">{t('chatOnlySearchDocs')}</h3>
              <ul className="m-0 list-none p-0">
                {found.docs.map((d) => (
                  <li key={d.id}><ListRow density="compact" title={d.title || t('chatOnlyDocsUntitled')} onPress={() => pick('doc', d.id, d.title)} data-testid="paired-search-doc" /></li>
                ))}
              </ul>
            </section>
          ) : null}
          {found.state === 'ready' && found.stories.length > 0 ? (
            <section aria-label={t('chatOnlySearchStories')} data-testid="paired-search-stories">
              <h3 className="m-0 px-2 text-ds-small font-semibold text-ds-ink-3">{t('chatOnlySearchStories')}</h3>
              <ul className="m-0 list-none p-0">
                {found.stories.map((s) => (
                  <li key={s.id}><ListRow density="compact" title={s.title || t('chatOnlyDocsUntitled')} subtitle={s.story_number != null ? String(s.story_number) : undefined} onPress={() => pick('story', s.id, s.title)} data-testid="paired-search-story" /></li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
