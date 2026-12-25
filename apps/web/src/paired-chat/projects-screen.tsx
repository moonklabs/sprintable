'use client';

// story 5228 (③ · the screens of the main computer on a phone) — the PROJECTS of the person, in one screen that fits a cell of the phone's bottom menu: the list the main computer already gives
// (`GET /api/projects` — the person's own projects of that organization, narrowed to the pairing's binding by the server), each with its name and, under it, the words the person wrote for that project (story 5237 — the main computer shows them beside the name); one press opens the STORIES of that
// project inside the same cell (`PairedStories`, with «목록으로» back to this list). The list itself only reads; the stories screen it opens keeps its own one write (the status of a story, as in the stories cell). No new row of the allow table.
// The cell draws only inside itself: no tab bar, no address, no heading of its own; the rows are the web's ds `ListRow`, the empty / failed states the ds ones.
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ds/button';
import { Chip } from '@/components/ds/chip';
import { EmptyState } from '@/components/ds/empty-state';
import { ErrorState } from '@/components/ds/error-state';
import { ListRow } from '@/components/ds/list-row';
import { fetchWithAuth } from '@/lib/db/client';
import { PairedStories } from './stories-screen';

interface ProjectRow { id: string; name: string; description: string | null } // (the list gives `{id, name, slug, description}` — the words are text, drawn as the row's second line; a project with none draws no second line)
type Load<T> = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; value: T };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function PairedProjects({ projectId }: { projectId: string | null; projectName: string | null }) {
  const t = useTranslations('chats');
  const [projects, setProjects] = useState<Load<ProjectRow[]>>({ state: 'loading' });
  const [open, setOpen] = useState<ProjectRow | null>(null);

  const ask = useCallback(async () => {
    setProjects({ state: 'loading' });
    try {
      const res = await fetchWithAuth('/api/projects');
      if (!res.ok) throw new Error(String(res.status));
      const list = ((await res.json()) as { data?: { id: string; name: string; description?: unknown }[] }).data;
      if (!Array.isArray(list)) throw new Error('shape');
      setProjects({ state: 'ready', value: list.filter((p) => typeof p?.id === 'string' && UUID.test(p.id)).map((p) => ({ id: p.id, name: p.name, description: typeof p.description === 'string' && p.description.trim() ? p.description.trim() : null })) });
    } catch { setProjects({ state: 'failed' }); }
  }, []);
  useEffect(() => { void ask(); }, [ask]);

  if (open) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="paired-projects-open">
        <div className="p-2"><Button type="button" variant="secondary" onClick={() => setOpen(null)} data-testid="paired-projects-back">{t('chatOnlyDocsBack')}</Button></div>
        <PairedStories key={open.id} projectId={open.id} projectName={open.name} />
      </div>
    );
  }
  if (projects.state === 'loading') return null;
  if (projects.state === 'failed') {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-4"><ErrorState title={t('chatOnlyDocsProjectsFailed')} onRetry={() => { void ask(); }} data-testid="paired-projects-failed" /></div>;
  }
  if (projects.value.length === 0) {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-4" data-testid="paired-projects-empty"><EmptyState title={t('chatOnlyDocsNoProjects')} /></div>;
  }
  return (
    <section aria-label={t('chatOnlyProjectsList')} className="focus-inset min-h-0 min-w-0 flex-1 overflow-y-auto" data-testid="paired-projects">
      <ul className="m-0 list-none p-0">
        {projects.value.map((p) => (
          <li key={p.id}>
            <ListRow
              onPress={() => setOpen(p)}
              title={p.name || t('chatOnlyDocsUntitled')}
              subtitle={p.description ?? undefined}
              trailing={p.id === projectId ? <Chip tone="action" dot data-testid="paired-projects-current">{t('chatOnlyProjectsCurrent')}</Chip> : null}
              data-testid="paired-projects-row"
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
