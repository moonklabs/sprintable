'use client';

// story 5228 (AC7 · PR 2) — a document edited from a second computer / a phone: the TITLE and the MARKDOWN TEXT as plain fields (the same shape as the «마크다운» tab of the main computer's editor), with the
// reading view of the documents screen as its «미리 보기». Nothing here asks a route outside the allow table: the document is read the way the reading pane reads it (`/api/docs/preview` · `/api/docs?project_id&slug`)
// and written with `PATCH /api/docs/{id}` (title · content · expected_updated_at only). The server judges everything else (who may edit · the line's end · a stale base → 409 · a cut of more than half → 400).
//
// What the screen itself guarantees:
//  · it never sends without the base (`expected_updated_at`) it read — no «overwrite» switch exists here, and a conflict is only ever answered with «load the latest», which keeps what the person wrote below it;
//  · what was typed is never thrown away by a refusal: a 403 / 404 / 409 / 400 / 422 / 5xx only says so (the text stays in the field, copyable), and a text that is not saved is kept as a DRAFT while this window lives
//    (leaving to the list, to the chat or to another document, and coming back, gives it back);
//  · a body that would not fit one request (the allow row's `body_cap_bytes`, counted on the JSON the request really is — quotes · line breaks cost two bytes each) is not sent at all.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { ErrorState } from '@/components/ds/error-state';
import { Input, Textarea } from '@/components/ds/input';
import { fetchWithAuth } from '@/lib/db/client';
import { docReadableHere } from '@/lib/chat-only-screen';
import { useWhenShownAgain } from './shown-again';

/** story 5228 (PR 3): the main computer's own editor, read when a document is opened for editing (a separate chunk: the chat's first screen does not load it) */
const DocEditor = lazy(() => import('@/components/docs/doc-editor').then((m) => ({ default: m.DocEditor })));
type Format = 'markdown' | 'html';

/** the most one request body may weigh: the allow table's `body_cap_bytes` of the two document write rows (four full records, like a message) */
export const DOC_BODY_MAX = 4 * 16358;
export const AUTOSAVE_MS = 2000;
const OLD_BODY_MAX = 16358;

export const bodyBytes = (body: unknown): number => new TextEncoder().encode(JSON.stringify(body)).length;

type Status = 'saved' | 'unsaved' | 'saving' | 'conflict' | 'forbidden' | 'gone' | 'toolong' | 'oldmain' | 'shrink' | 'later' | 'titleempty';
/** after these only the person's own next step goes on: no automatic save is made (another try would only be refused again) */
const HARD: ReadonlySet<Status> = new Set<Status>(['conflict', 'forbidden', 'gone']);

interface Loaded { id: string; slug: string; projectId: string; title: string; content: string; updatedAt: string; format: Format }
type Phase = { k: 'loading' } | { k: 'failed' } | { k: 'format' } | { k: 'ready' };

/** the text of a document that was not saved when its editor was left: kept in this window only, given back when the same document is edited again */
const drafts = new Map<string, { title: string; content: string; base: string; owner: object }>();
/** (for the tests: every test starts with no draft of an earlier one) */
export const forgetDrafts = (): void => { drafts.clear(); };

async function readDoc(ref: string, bound: string | null): Promise<Loaded | 'format'> {
  const pre = await fetchWithAuth(`/api/docs/preview?q=${encodeURIComponent(ref)}`);
  if (!pre.ok) throw new Error('preview');
  const p = ((await pre.json()) as { data?: { id?: unknown; slug?: unknown; projectId?: unknown } }).data;
  if (!p || typeof p.id !== 'string' || typeof p.slug !== 'string' || typeof p.projectId !== 'string' || !docReadableHere(p.projectId, bound)) throw new Error('shape');
  const res = await fetchWithAuth(`/api/docs?project_id=${p.projectId}&slug=${encodeURIComponent(p.slug)}`);
  if (!res.ok) throw new Error('doc');
  const d = ((await res.json()) as { data?: Record<string, unknown> }).data;
  if (!d || typeof d.id !== 'string' || typeof d.title !== 'string' || typeof d.content !== 'string' || typeof d.updated_at !== 'string') throw new Error('shape');
  if (d.content_format !== 'markdown' && d.content_format !== 'html') return 'format';
  return { id: d.id, slug: p.slug, projectId: p.projectId, title: d.title, content: d.content, updatedAt: d.updated_at, format: d.content_format };
}

export function DocEdit({ docRef, boundProjectId, onDone }: { docRef: string; boundProjectId: string | null; onDone: (saved?: { title: string }) => void }) {
  const t = useTranslations('chats');
  const tDocs = useTranslations('docs');
  const [format, setFormat] = useState<Format>('markdown');
  const [phase, setPhase] = useState<Phase>({ k: 'loading' });
  const [title, setTitleState] = useState('');
  const [content, setContentState] = useState('');
  const [status, setStatus] = useState<Status>('saved');
  const [mine, setMine] = useState<{ title: string; content: string } | null>(null);
  const [restored, setRestored] = useState(false);
  const docRefd = useRef<Loaded | null>(null);
  const titleRef = useRef('');
  const contentRef = useRef('');
  const savedRef = useRef({ title: '', content: '' });
  const baseRef = useRef('');
  const flight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusRef = useRef<Status>('saved');
  const alive = useRef(true);
  const say = useCallback((s: Status) => { statusRef.current = s; if (alive.current) setStatus(s); }, []);
  const dirty = () => titleRef.current !== savedRef.current.title || contentRef.current !== savedRef.current.content;
  const owner = useRef<object>({});
  const putDraft = () => { const d = docRefd.current; if (d) drafts.set(d.id, { title: titleRef.current, content: contentRef.current, base: baseRef.current, owner: owner.current }); };
  /** as the editor is left: what is not saved is kept — and so is the text of a save that is still in flight (it may land, and then the draft only says what to do from there) */
  const writeDraft = () => { const d = docRefd.current; if (!d) return; if (dirty() || flight.current) putDraft(); else drafts.delete(d.id); };
  /** while the editor is here: the draft follows the text. After it was LEFT: a late answer of its own save may only follow ITS OWN entry (the new base, or «saved after all»); a newer editor's draft of the same document is never touched */
  const keepDraft = () => {
    const d = docRefd.current; if (!d) return;
    if (alive.current) { writeDraft(); return; }
    if (drafts.get(d.id)?.owner !== owner.current) return;
    if (dirty()) putDraft(); else drafts.delete(d.id);
  };

  const open = useCallback(async () => {
    setPhase({ k: 'loading' });
    try {
      const got = await readDoc(docRef, boundProjectId);
      if (!alive.current) return;
      if (got === 'format') { setPhase({ k: 'format' }); return; }
      docRefd.current = got;
      savedRef.current = { title: got.title, content: got.content };
      baseRef.current = got.updatedAt;
      let draft = drafts.get(got.id);
      if (draft && draft.title === got.title && draft.content === got.content) { drafts.delete(got.id); draft = undefined; } // (it was saved after all: nothing to give back, and its old base is no base)
      titleRef.current = draft?.title ?? got.title; contentRef.current = draft?.content ?? got.content;
      if (draft) baseRef.current = draft.base;
      setFormat(got.format); setTitleState(titleRef.current); setContentState(contentRef.current); setRestored(draft !== undefined && dirty());
      say(dirty() ? 'unsaved' : 'saved');
      setPhase({ k: 'ready' });
    } catch { if (alive.current) setPhase({ k: 'failed' }); }
  }, [docRef, boundProjectId, say]);
  useEffect(() => { alive.current = true; void open(); return () => { alive.current = false; }; }, [open]);

  const save = useCallback(async (): Promise<void> => {
    const d = docRefd.current;
    if (!d || flight.current) return;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const nextTitle = titleRef.current; const nextContent = contentRef.current;
    const patch: { title?: string; content?: string } = {};
    if (nextTitle !== savedRef.current.title) patch.title = nextTitle;
    if (nextContent !== savedRef.current.content) patch.content = nextContent;
    if (patch.title === undefined && patch.content === undefined) { say('saved'); return; }
    if (patch.title !== undefined && patch.title.trim() === '') { say('titleempty'); return; }
    const body = { ...patch, expected_updated_at: baseRef.current };
    if (bodyBytes(body) > DOC_BODY_MAX) { say('toolong'); return; }
    flight.current = true; say('saving');
    try {
      const res = await fetchWithAuth(`/api/docs/${d.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) {
        const at = ((await res.json().catch(() => null)) as { updated_at?: unknown } | null)?.updated_at; // (the edit's answer is the bare document — the row's `proxy_json`)
        if (typeof at !== 'string') { say('later'); return; } // (no base to go on from: nothing is taken as saved)
        baseRef.current = at;
        savedRef.current = { title: patch.title ?? savedRef.current.title, content: patch.content ?? savedRef.current.content };
        keepDraft();
        if (dirty()) { say('unsaved'); if (alive.current) schedule(); } else say('saved');
        return;
      }
      if (res.status === 409) { say('conflict'); return; }
      if (res.status === 403) { say('forbidden'); return; }
      if (res.status === 404) { say('gone'); return; }
      if (res.status === 400) { say('shrink'); return; }
      if (res.status === 413) { say('toolong'); return; }
      if (res.status === 422) {
        const code = ((await res.json().catch(() => null)) as { error?: { code?: unknown } } | null)?.error?.code;
        say(code === 'message_too_long' && bodyBytes(body) > OLD_BODY_MAX ? 'oldmain' : 'later');
        return;
      }
      say('later');
    } catch { say('later'); } finally { flight.current = false; keepDraft(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [say]);
  const saveRef = useRef(save);
  useEffect(() => { saveRef.current = save; }, [save]);
  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; void saveRef.current(); }, AUTOSAVE_MS);
  }, []);

  // the editor is left (to the list · the chat · another document): what is not saved is tried once, and kept as a draft either way
  useEffect(() => () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (docRefd.current && dirty() && !HARD.has(statusRef.current) && !flight.current) void saveRef.current();
    writeDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const edited = (nextTitle: string, nextContent: string) => {
    titleRef.current = nextTitle; contentRef.current = nextContent;
    armed.current = false;
    keepDraft();
    setRestored(false);
    if (HARD.has(statusRef.current)) return; // (the person's own next step: «load the latest» · back to reading)
    say(dirty() ? 'unsaved' : 'saved');
    if (dirty()) schedule();
  };

  /** the editor tidies what it was given when it opens (an empty last paragraph, the spelling of a tag…): that is no edit of the person's — when nothing was changed yet it becomes the clean base (nothing is written), as on the main computer */
  const normalize = (next: string) => {
    if (contentRef.current !== savedRef.current.content) return;
    savedRef.current = { ...savedRef.current, content: next };
    contentRef.current = next;
    setContentState(next);
  };

  const loadLatest = async () => {
    try {
      const got = await readDoc(docRef, boundProjectId);
      if (got === 'format' || !alive.current) return;
      setMine({ title: titleRef.current, content: contentRef.current }); // (read NOW, after the answer came: whatever was typed while the latest was being read is in it)
      savedRef.current = { title: got.title, content: got.content }; baseRef.current = got.updatedAt;
      titleRef.current = got.title; contentRef.current = got.content;
      setFormat(got.format); setTitleState(got.title); setContentState(got.content);
      drafts.delete(got.id);
      say('saved');
    } catch { say('later'); }
  };

  /**
   * story 5228 (AC7 «다른 기기에 바로 보인다»): when the window is shown again a CLEAN editor reads the document once more — what another device saved is what the fields show. Words that are not saved come first, always: nothing is read while there is
   * something typed (not saved), a save on its way, a save about to start, a draft given back, or a line that is not «saved» (a conflict is answered the way it always was: the person's own «load the latest»). Typing that starts while the read is on its way also wins.
   */
  const refreshIfClean = () => {
    const clean = () => docRefd.current !== null && !dirty() && !flight.current && timer.current === null && statusRef.current === 'saved';
    if (!clean()) return;
    void (async () => {
      try {
        const got = await readDoc(docRef, boundProjectId);
        if (got === 'format' || !alive.current || !clean() || got.updatedAt === baseRef.current) return;
        docRefd.current = got;
        savedRef.current = { title: got.title, content: got.content }; baseRef.current = got.updatedAt;
        titleRef.current = got.title; contentRef.current = got.content;
        setFormat(got.format); setTitleState(got.title); setContentState(got.content);
        drafts.delete(got.id);
      } catch { /* (the fields keep what they show: a read that fails changes nothing) */ }
    })();
  };
  useWhenShownAgain(refreshIfClean);

  // «back»: what is not saved is tried first; when it still is not saved the person STAYS (the line says why) — pressing again leaves, the text kept as a draft
  const armed = useRef(false);
  const back = async () => {
    if (docRefd.current && dirty() && !HARD.has(statusRef.current)) await save();
    if (docRefd.current && dirty() && !armed.current) { armed.current = true; return; }
    onDone(dirty() ? undefined : { title: savedRef.current.title }); // (story 5228: what is saved is what the reading pane's heading shows next — a draft that is kept is not)
  };

  if (phase.k === 'loading') return null;
  if (phase.k === 'failed') return <div className="flex min-h-0 flex-1 items-center justify-center p-4"><ErrorState title={t('chatOnlyDocEditLoadFailed')} onRetry={() => { void open(); }} data-testid="paired-doc-edit-failed" /></div>;
  if (phase.k === 'format') {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3" data-testid="paired-doc-edit-format">
        <Banner tone="note">{t('chatOnlyDocEditOtherFormat')}</Banner>
        <div><Button type="button" variant="secondary" onClick={() => onDone()}>{t('chatOnlyDocEditBack')}</Button></div>
      </div>
    );
  }

  const note: Record<Status, string | null> = {
    saved: mine ? t('chatOnlyDocEditMineUnsaved') : t('chatOnlyDocEditSaved'), unsaved: t('chatOnlyDocEditUnsaved'), saving: t('chatOnlyDocEditSaving'), conflict: null, forbidden: null, gone: null,
    toolong: null, oldmain: null, shrink: null, later: null, titleempty: null,
  };
  const banner: Partial<Record<Status, { tone: 'failed' | 'note'; text: string }>> = {
    conflict: { tone: 'failed', text: t('chatOnlyDocEditConflict') }, forbidden: { tone: 'failed', text: t('chatOnlyDocEditForbidden') }, gone: { tone: 'failed', text: t('chatOnlyDocEditGone') },
    toolong: { tone: 'note', text: t('chatOnlyDocEditTooLong') }, oldmain: { tone: 'failed', text: t('chatOnlyDocEditOldMain') }, shrink: { tone: 'note', text: t('chatOnlyDocEditShrink') },
    later: { tone: 'failed', text: t('chatOnlyDocEditLater') }, titleempty: { tone: 'note', text: t('chatOnlyDocEditTitleEmpty') },
  };
  const shown = banner[status];
  const action = status === 'conflict'
    ? <Button type="button" variant="secondary" onClick={() => { void loadLatest(); }} data-testid="paired-doc-edit-latest">{t('chatOnlyDocEditLoadLatest')}</Button>
    : status === 'later' || status === 'oldmain'
      ? <Button type="button" variant="secondary" onClick={() => { void save(); }} data-testid="paired-doc-edit-retry">{status === 'oldmain' ? t('chatOnlyDocEditOldMainRetry') : t('chatOnlyDocEditRetry')}</Button>
      : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3" data-testid="paired-doc-edit">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" onClick={() => { void back(); }} data-testid="paired-doc-edit-back">{t('chatOnlyDocEditBack')}</Button>
        <span role="status" aria-live="polite" className="ml-auto text-ds-small text-ds-ink-2" data-testid="paired-doc-edit-status">{note[status] ?? ''}</span>
      </div>
      {restored ? <Banner tone="info" onDismiss={() => setRestored(false)}>{t('chatOnlyDocEditRestored')}</Banner> : null}
      {shown ? <div data-testid="paired-doc-edit-banner" data-status={status}><Banner tone={shown.tone} action={action}>{shown.text}</Banner></div> : null}
      <Input aria-label={t('chatOnlyDocEditTitle')} value={title} onChange={(e) => { setTitleState(e.target.value); edited(e.target.value, contentRef.current); }} data-testid="paired-doc-edit-title" />
      <div className="min-h-0 flex-1 overflow-hidden" data-testid="paired-doc-edit-body">
        <Suspense fallback={null}>
          <DocEditor
            value={content}
            contentFormat={format}
            projectId={docRefd.current?.projectId}
            currentDocId={docRefd.current?.id}
            onChange={(v) => { setContentState(v); edited(titleRef.current, v); }}
            onNormalize={normalize}
            labels={{
              contentFormat: tDocs('contentFormat'), markdown: tDocs('formatMarkdown'), preview: tDocs('formatPreview'), save: tDocs('save'), toolbar: tDocs('toolbar'), placeholder: tDocs('editorPlaceholder'),
              h1: tDocs('toolbarH1'), h2: tDocs('toolbarH2'), bold: tDocs('toolbarBold'), italic: tDocs('toolbarItalic'), bullet: tDocs('toolbarBullet'), quote: tDocs('toolbarQuote'), code: tDocs('toolbarCode'),
              link: tDocs('toolbarLink'), autosave: tDocs('autosave'), undo: tDocs('toolbarUndo'), redo: tDocs('toolbarRedo'),
            }}
          />
        </Suspense>
      </div>
      {mine ? (
        <section className="flex flex-col gap-1" aria-label={t('chatOnlyDocEditMine')} data-testid="paired-doc-edit-mine">
          <p className="m-0 text-ds-small text-ds-ink-2">{t('chatOnlyDocEditMine')}</p>
          <Textarea readOnly value={`${mine.title}\n\n${mine.content}`} className="max-h-48 font-mono text-base lg:text-sm" data-testid="paired-doc-edit-mine-text" />
          <div><Button type="button" variant="quiet" onClick={() => setMine(null)}>{t('chatOnlyDocEditMineClose')}</Button></div>
        </section>
      ) : null}
    </div>
  );
}
