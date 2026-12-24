'use client';

import { useEffect, useCallback, useId, useRef, useState } from 'react';
import React, { type RefObject } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import { usePortalMenuKeys } from '@/components/shared/anchored-popover';
import { BubbleMenu } from '@tiptap/react/menus';
import { registerDocIdProvider } from './extensions/image-upload';
import { Bold, Italic, Strikethrough, Code, Link2, Highlighter, Undo2, Redo2, Plus, ImageIcon, Paperclip } from 'lucide-react';
import { pickAndUpload } from './extensions/slash-command';
import { type SlashMenuStrings } from './extensions/slash-command';
import { DocToc } from './doc-toc';
import { useFileErrorNotice } from './use-file-error-notice';
import { type DocHeading } from './doc-heading-utils';
import { markdownToHtml, htmlToMarkdown } from './lib/content-converter';
import { createDocEditorExtensions } from './doc-editor-extensions';
import { computeHeadingAnchors } from './extensions/heading-ids';
import { MobileSelectionMenu } from './mobile-selection-menu';
import { shouldShowDesktopBubbleMenu } from './bubble-menu-visibility';
import { useTranslations } from 'next-intl';
import { useChatOnlyScreen } from '@/lib/chat-only-screen';
import { Button as DsButton } from '@/components/ds/button';
import { IconButton } from '@/components/ds/icon-button';

type ContentFormat = 'markdown' | 'html';
type ViewMode = 'preview' | 'markdown';

export function DocEditor({
  value,
  contentFormat,
  editable = true,
  currentDocId,
  onNavigate,
  onFileError,
  projectId,
  onChange,
  onNormalize,
  onSave,
  isDirty = false,
  autosave = true,
  onAutosaveToggle,
  title,
  onTitleChange,
  titlePlaceholder,
  titleAutoFocus,
  breadcrumb,
  urlSlot,
  actions,
  metaSlot,
  dispatchSlot,
  onOpenTree,
  syncBanner,
  labels,
}: {
  value: string;
  contentFormat: ContentFormat;
  editable?: boolean;
  currentDocId?: string;
  onNavigate?: (slug: string) => void;
  onFileError?: (message: string) => void;
  projectId?: string;
  onChange: (value: string) => void;
  /** story #4339(AC7) — 편집 없이 편집기가 값을 다듬은 결과(열 때 · 불러온 뒤 · 플러그인 정규화). 사용자 편집이 아니다 — 받는 쪽은
   *  이 값을 «깨끗한 기준»으로 삼는다(쓰기 없이). 없으면 무시. */
  onNormalize?: (value: string) => void;
  onContentFormatChange?: (format: ContentFormat) => void;
  onSave?: () => Promise<boolean>;
  isDirty?: boolean;
  autosave?: boolean;
  onAutosaveToggle?: (enabled: boolean) => void;
  title?: string;
  onTitleChange?: (value: string) => void;
  titlePlaceholder?: string;
  titleAutoFocus?: boolean;
  breadcrumb?: React.ReactNode;
  /** Inline URL chip slot, rendered under the title (above the tab bar). */
  urlSlot?: React.ReactNode;
  actions?: React.ReactNode;
  /** §3-2 단일 슬림 헤더: 제목 아래 muted 메타 서브라인(수정 이력 N · 시각). 배지는 DocGateSection SSOT. */
  metaSlot?: React.ReactNode;
  /** 박스1: 담당자 아바타+popover(헤더 액션 클러스터·glanceable owner). */
  dispatchSlot?: React.ReactNode;
  /** 박스1: 모바일 트리 드로어 열기(헤더 좌측 트리 아이콘·lg:hidden·칩 띠 대체). */
  onOpenTree?: () => void;
  /** Sync-state off-ramp banner (conflict / remote-changed), rendered below the toolbar. */
  syncBanner?: React.ReactNode;
  labels: {
    contentFormat: string;
    markdown: string;
    preview: string;
    save: string;
    toolbar: string;
    placeholder: string;
    h1: string;
    h2: string;
    bold: string;
    italic: string;
    bullet: string;
    quote: string;
    code: string;
    link: string;
    autosave: string;
    undo: string;
    redo: string;
  };
}) {
  const tEditor = useTranslations('docs');
  // story #3866 — 빈 검색결과 문구는 canvas ns의 기존 storyPickerEmpty 키 재사용(같은 문장을
  // 새 키로 중복시키지 않는다). i18n-key-coverage 규율(위 119행 주석)과 동형으로 이 useTranslations
  // 호출과 t() 호출이 "같은 파일"이어야 하므로 여기서 미리 resolve해 넘긴다.
  const tCanvas = useTranslations('canvas');
  // story ab2fd813(#2028) — 슬래시 팝업은 React 트리 밖(body append via createRoot)에
  // 렌더돼 slash-command.tsx 안에서 useTranslations를 직접 못 쓴다. 여기서 문자열을 미리
  // resolve해 createSlashCommandExtension에 주입한다. i18n-key-coverage.test.ts는
  // useTranslations 할당과 t('key') 호출이 "같은 파일"일 때만 키를 검증하므로, 이 tSlash 호출은
  // 반드시 이 파일(doc-editor.tsx) 안에서 각 키를 개별 리터럴로 호출해야 한다(동적 키 조합 금지).
  const tSlash = useTranslations('docs.slashMenu');
  const slashMenuStrings: SlashMenuStrings = {
    categories: {
      text: tSlash('categories.text'),
      list: tSlash('categories.list'),
      block: tSlash('categories.block'),
      media: tSlash('categories.media'),
      advanced: tSlash('categories.advanced'),
    },
    // story #4377 — 제목도 로케일(예전엔 slash-command.tsx 영어 리터럴).
    titles: {
      heading1: tSlash('items.heading1.title'),
      heading2: tSlash('items.heading2.title'),
      heading3: tSlash('items.heading3.title'),
      bulletList: tSlash('items.bulletList.title'),
      orderedList: tSlash('items.orderedList.title'),
      checklist: tSlash('items.checklist.title'),
      codeBlock: tSlash('items.codeBlock.title'),
      blockquote: tSlash('items.blockquote.title'),
      callout: tSlash('items.callout.title'),
      table: tSlash('items.table.title'),
      image: tSlash('items.image.title'),
      file: tSlash('items.file.title'),
      embed: tSlash('items.embed.title'),
      mermaidDiagram: tSlash('items.mermaidDiagram.title'),
      columns: tSlash('items.columns.title'),
      mathBlock: tSlash('items.mathBlock.title'),
      mathInline: tSlash('items.mathInline.title'),
      toggle: tSlash('items.toggle.title'),
      pageEmbed: tSlash('items.pageEmbed.title'),
      horizontalRule: tSlash('items.horizontalRule.title'),
    },
    items: {
      heading1: tSlash('items.heading1.description'),
      heading2: tSlash('items.heading2.description'),
      heading3: tSlash('items.heading3.description'),
      bulletList: tSlash('items.bulletList.description'),
      orderedList: tSlash('items.orderedList.description'),
      checklist: tSlash('items.checklist.description'),
      codeBlock: tSlash('items.codeBlock.description'),
      blockquote: tSlash('items.blockquote.description'),
      callout: tSlash('items.callout.description'),
      table: tSlash('items.table.description'),
      image: tSlash('items.image.description'),
      file: tSlash('items.file.description'),
      embed: tSlash('items.embed.description'),
      mermaidDiagram: tSlash('items.mermaidDiagram.description'),
      columns: tSlash('items.columns.description'),
      mathBlock: tSlash('items.mathBlock.description'),
      mathInline: tSlash('items.mathInline.description'),
      toggle: tSlash('items.toggle.description'),
      pageEmbed: tSlash('items.pageEmbed.description'),
      horizontalRule: tSlash('items.horizontalRule.description'),
    },
    embedPrompt: tSlash('embedPrompt'),
    mermaidDefault: { start: tSlash('mermaidDefault.start'), end: tSlash('mermaidDefault.end') },
    toggleDefaultTitle: tSlash('toggleDefaultTitle'),
    columnsSearchAlias: tSlash('items.columns.searchAlias'),
    listLabel: tSlash('listLabel'),
  };
  const suppressUpdateRef = useRef(false);
  // 편집기 콜백은 처음 만든 때의 prop을 붙잡으므로 최신 값은 ref로 읽는다.
  const onNormalizeRef = useRef(onNormalize);
  useEffect(() => { onNormalizeRef.current = onNormalize; }, [onNormalize]);
  const serialize = useCallback((html: string) => (contentFormat === 'markdown' ? htmlToMarkdown(html) : html), [contentFormat]);
  const [viewMode, setViewMode] = useState<ViewMode>('preview');
  const [tocHeadings, setTocHeadings] = useState<DocHeading[]>([]);
  const [isFocused, setIsFocused] = useState(false);
  const editorContentRef = useRef<HTMLDivElement>(null);
  // S4 첨부 진입: gutter "+" 위치 / DnD active-zone.
  const [gutterTop, setGutterTop] = useState<number | null>(null);
  const [insertMenuOpen, setInsertMenuOpen] = useState(false);
  // story #4364 AC3 — 삽입 메뉴도 코드 블록 언어 목록과 같은 공용 훅(4349): Esc = 닫고 «+» 트리거로 · 열면 첫 항목 초점 · ↑↓ · ARIA.
  const insertTriggerRef = useRef<HTMLButtonElement>(null);
  const insertMenuRef = useRef<HTMLDivElement>(null);
  const closeInsertMenu = useCallback(() => setInsertMenuOpen(false), [setInsertMenuOpen]);
  const insertKeys = usePortalMenuKeys({
    open: insertMenuOpen, onClose: closeInsertMenu, popoverRef: insertMenuRef, triggerRef: insertTriggerRef, kind: 'menu',
  });
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);

  // story 4892 (UI-9 §5 #3) — a failed attach is shown (an error toast unless the page passes its own handler); it used to vanish when no handler was passed.
  useFileErrorNotice(onFileError);
  const connected = useChatOnlyScreen(); // story 5228: the second computer's window — no upload, no `#` story search, no address of a stored file (not rows of its table)

  const editor = useEditor({
    immediatelyRender: false,
    // story #4339 — 확장 목록은 한 곳(doc-editor-extensions.ts) — 왕복 테스트가 같은 목록으로 연다.
    extensions: createDocEditorExtensions({
      placeholder: labels.placeholder,
      projectId,
      currentDocId,
      onNavigate,
      wikiLinkNotFoundLabel: tEditor('notFound'),
      storyPickerEmptyLabel: tCanvas('storyPickerEmpty'),
      slashMenuStrings,
      connected,
    }),
    editable,
    content: contentFormat === 'markdown' ? markdownToHtml(value) : value,
    onUpdate: ({ editor: e, transaction }) => {
      if (suppressUpdateRef.current) return;
      // story #4339(AC7) — 편집 없이 연 문서는 onChange를 내지 않는다. tiptap은 문서를 바꾸지 않은 거래에도 update를 낸다:
      // `setEditable`(빈 거래) · BubbleMenu의 옵션 갱신(meta만)에 플러그인 appendTransaction(끝 빈 문단 · 표 보정)이 붙어 정규화된 값이
      // 사용자 편집처럼 나갔다 → 저장 표시 «변경사항 있음» · 자동 저장. 실제 편집(입력 · 붙여넣기 · 업로드 교체)은 뿌리 거래가 문서를 바꾼다.
      if (!transaction.docChanged) {
        // 정규화만 한 거래(끝 빈 문단 등) — 편집이 아니라 기준을 다듬은 것이라 onNormalize로(쓰기 없이 깨끗한 기준 갱신).
        onNormalizeRef.current?.(contentFormat === 'markdown' ? htmlToMarkdown(e.getHTML()) : e.getHTML());
        return;
      }
      const html = e.getHTML();
      if (contentFormat === 'markdown') {
        onChange(htmlToMarkdown(html));
      } else {
        onChange(html);
      }
    },
    onCreate: ({ editor: e }) => {
      onNormalizeRef.current?.(contentFormat === 'markdown' ? htmlToMarkdown(e.getHTML()) : e.getHTML());
    },
    onFocus: () => setIsFocused(true),
    onBlur: () => setIsFocused(false),
  });

  // story #4380(PO) — 편집기(tiptap role="textbox")에 이름이 없었다(axe aria-input-field-name). 제목 칸에 글자가 있으면 그 칸을
  // 이름으로(aria-labelledby — 제목을 고치면 따라감), 제목이 비었거나 제목 칸이 없으면 로케일 이름(빈 labelledby는 이름 0이 된다).
  const titleId = useId();
  const hasTitleName = title !== undefined && title.trim() !== '';
  const bodyLabel = tEditor('editorBodyLabel');
  useEffect(() => {
    const el = editor?.view.dom;
    if (!el) return;
    if (hasTitleName) {
      el.setAttribute('aria-labelledby', titleId);
      el.removeAttribute('aria-label');
    } else {
      el.setAttribute('aria-label', bodyLabel);
      el.removeAttribute('aria-labelledby');
    }
  }, [editor, hasTitleName, titleId, bodyLabel]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editable);
  }, [editor, editable]);

  // 업로드 확장이 라이브로 읽는 docId 등록(doc 전환 대응·storage mutate / ref 전달 회피).
  useEffect(() => {
    if (!editor) return;
    return registerDocIdProvider(editor, () => currentDocId);
  }, [editor, currentDocId]);

  // gutter "+" 위치(현재 캐럿 줄) 추적.
  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      const wrap = editorContentRef.current;
      if (!wrap) return;
      try {
        const { from } = editor.state.selection;
        const coords = editor.view.coordsAtPos(from);
        const rect = wrap.getBoundingClientRect();
        setGutterTop(coords.top - rect.top + wrap.scrollTop);
      } catch {
        setGutterTop(null);
      }
    };
    sync();
    editor.on('selectionUpdate', sync);
    editor.on('update', sync);
    editor.on('focus', sync);
    return () => {
      editor.off('selectionUpdate', sync);
      editor.off('update', sync);
      editor.off('focus', sync);
    };
  }, [editor]);

  // 메뉴 바깥 클릭 시 닫기.
  useEffect(() => {
    if (!insertMenuOpen) return;
    const close = () => setInsertMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [insertMenuOpen]);

  const openImagePicker = useCallback(() => {
    if (editor) pickAndUpload(editor, 'image/*');
    setInsertMenuOpen(false);
  }, [editor, setInsertMenuOpen]);
  const openFilePicker = useCallback(() => {
    if (editor) pickAndUpload(editor);
    setInsertMenuOpen(false);
  }, [editor, setInsertMenuOpen]);

  // DnD active-zone — 파일 드래그 동안 점선 오버레이(실 drop 은 ProseMirror handleDrop 처리).
  const onDragEnter = useCallback((e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  }, [setIsDragging]);
  const onDragLeave = useCallback(() => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  }, [setIsDragging]);
  const onDrop = useCallback(() => {
    dragDepthRef.current = 0;
    setIsDragging(false);
  }, [setIsDragging]);

  // Extract TOC headings from editor. 앵커 id는 HeadingIds 확장이 decoration으로 그린다 — story #4339: 예전엔 여기서 편집기 DOM의 h1~h3에
  // `el.id`를 직접 써서 ProseMirror가 그 변경을 사용자 편집으로 다시 읽었고, 제목 바로 뒤 수식 글이 비워져 자동 저장됐다.
  useEffect(() => {
    if (!editor) return;
    const update = () => {
      setTocHeadings(computeHeadingAnchors(editor.state.doc).map(({ level, text, id }) => ({ level: level as DocHeading['level'], text, id })));
    };
    update();
    editor.on('update', update);
    return () => { editor.off('update', update); };
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const currentHtml = editor.getHTML();
    const incomingHtml = contentFormat === 'markdown' ? markdownToHtml(value) : value;

    if (currentHtml === incomingHtml) return;

    const currentOutput = contentFormat === 'markdown' ? htmlToMarkdown(currentHtml) : currentHtml;
    if (currentOutput === value) return;

    suppressUpdateRef.current = true;
    editor.commands.setContent(incomingHtml, { emitUpdate: false });
    suppressUpdateRef.current = false;
    // 불러온 값을 편집기가 다듬은 모양 — 깨끗한 기준(story #4339 AC7).
    onNormalizeRef.current?.(serialize(editor.getHTML()));
  }, [editor, value, contentFormat, serialize]);

  const rawMarkdown = contentFormat === 'markdown' ? value : htmlToMarkdown(value);

  const handleTextareaChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const md = e.target.value;
      if (contentFormat === 'markdown') {
        onChange(md);
      } else {
        onChange(markdownToHtml(md));
      }
    },
    [contentFormat, onChange],
  );

  const scrollToHeading = useCallback((id: string) => {
    const root = editorContentRef.current;
    const el = root?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const addLink = useCallback(() => {
    if (!editor) return;
    const url = window.prompt(tEditor('linkUrlPrompt'));
    if (url) editor.chain().focus().setLink({ href: url }).run();
  }, [editor, tEditor]);

  // addImage/insertTable: 데스크 영구 툴바 제거로 dead code화 — 이미지/표는 slash command(/)으로 도달(기능 보존).

  const titleRef = useRef<HTMLTextAreaElement>(null);

  const autoResizeTitle = useCallback((el: HTMLTextAreaElement) => {
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  useEffect(() => {
    if (titleRef.current) autoResizeTitle(titleRef.current);
  }, [title, autoResizeTitle]);

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-ds-panel border border-ds-line bg-ds-background max-md:h-[100dvh]">
      {/* 수직 밀도 재설계: 12+ 밴드 → 슬림 sticky 헤더 1줄 통합(breadcrumb·제목·메타·url·탭·TOC·액션·
          자동저장·저장). 영구 툴바·별도 저장바·중복 헤더 밴드 제거(기능 위치만 이동·제거 0). content dominant(~74%).
          포맷=BubbleMenu(선택)·slash(/)·단축키·모바일 하단 툴바로 도달. */}
      <header className="sticky top-0 z-10 flex flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-ds-line bg-ds-background px-3 py-1.5">
        {/* 박스1: 모바일 트리 아이콘(칩 띠 대체·lg:hidden·드로어 트리거·데스크는 사이드바 트리) */}
        {onOpenTree ? (
          <IconButton icon="left_panel_open" label={tEditor('openDocTree')} onClick={onOpenTree} className="lg:hidden" />
        ) : null}
        {breadcrumb ? <div className="hidden shrink-0 items-center lg:flex">{breadcrumb}</div> : null}
        {title !== undefined ? (
          /* 인라인 제목 1줄(editable textarea·whitespace-nowrap·flex-1 min-w-0·편집 기능 보존) */
          <textarea
            ref={titleRef}
            id={titleId}
            value={title}
            onChange={(e) => {
              onTitleChange?.(e.target.value);
              autoResizeTitle(e.target);
            }}
            placeholder={titlePlaceholder ?? tEditor('titlePlaceholder')}
            autoFocus={titleAutoFocus}
            rows={1}
            className="min-w-[7rem] flex-1 resize-none overflow-hidden whitespace-nowrap bg-transparent text-lg font-bold leading-snug outline-none placeholder:text-muted-foreground touch:py-2.5"
          />
        ) : null}
        {metaSlot ? <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline-flex">{metaSlot}</span> : null}
        {urlSlot ? <div className="hidden shrink-0 lg:block">{urlSlot}</div> : null}
        {/* story #4361(유나 실측 390/360) — 헤더는 이미 flex-wrap이라 이 무리는 새 줄로 내려가지만, 무리 자체(456px)가 한 줄 폭보다 넓어
            카드(overflow-hidden) 밖으로 잘렸다. `lg` 미만에서는 무리가 카드 폭을 넘지 않고(max-w-full) 안에서 줄을 바꾼다(flex-wrap) —
            조작을 더 숨기지 않고 전부 카드 안 · 누를 수 있게(가로 스크롤 줄 아님). `lg` 이상은 예전 한 줄 그대로. */}
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5 lg:max-w-none lg:flex-nowrap" data-testid="doc-editor-toolbar-actions">
          {/* compact 탭 세그먼트 */}
          <div className="inline-flex gap-0.5 rounded-ds-control border border-ds-line bg-ds-surface-sunk p-0.5">
            {(['preview', 'markdown'] as const).map((mode) => (
              <DsButton
                key={mode}
                type="button"
                aria-pressed={viewMode === mode}
                onClick={() => setViewMode(mode)}
                variant={viewMode === mode ? 'secondary' : 'quiet'}
                className="h-6 px-2"
              >
                {mode === 'preview' ? labels.preview : labels.markdown}
              </DsButton>
            ))}
          </div>
          {/* TOC — ≥3 headings */}
          <DocToc headings={tocHeadings} onHeadingClick={scrollToHeading} />
          {/* 자동저장 토글(별도 저장바서 헤더로 이동·라벨=title 속성·compact) */}
          {onAutosaveToggle ? (
            <button
              type="button"
              role="switch"
              aria-checked={autosave}
              onClick={() => onAutosaveToggle(!autosave)}
              title={labels.autosave}
              aria-label={labels.autosave}
              className="flex shrink-0 items-center touch:relative touch:after:absolute touch:after:-inset-x-2 touch:after:-inset-y-3.25"
            >
              <span
                className={`relative inline-flex h-[18px] w-[30px] flex-shrink-0 items-center rounded-full transition-colors ${
                  autosave ? 'bg-success' : 'bg-ds-line-strong'
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 transform rounded-full bg-background shadow-sm transition-transform ${
                    autosave ? 'translate-x-[14px]' : 'translate-x-[3px]'
                  }`}
                />
              </span>
            </button>
          ) : null}
          {/* 저장 버튼(별도 저장바서 헤더로 이동) */}
          {onSave ? (
            <DsButton type="button" variant="primary" onClick={() => void onSave()} disabled={!isDirty}>
              {labels.save}
            </DsButton>
          ) : null}
          {/* 박스1: 담당자 아바타+popover(glanceable owner·Dispatch 밴드 대체) */}
          {dispatchSlot}
          {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
        </div>
      </header>

      {/* Sync off-ramp banner (conflict / remote-changed) — below the toolbar, above content */}
      {syncBanner ? <div className="px-3 pt-2">{syncBanner}</div> : null}

      {/* Floating bubble toolbar — visible on text selection in preview mode */}
      {editor && editable && viewMode === 'preview' && (
        <>
        <BubbleMenu
          editor={editor}
          // story #4368 — 렌더마다 새 함수(예전 `() => !isMobileDevice()`와 같은 모양)를 유지한다: BubbleMenu가 렌더마다 옵션을 갱신하며
          // 내는 meta 거래가 지금 «깨끗한 기준»의 끝 빈 문단 정규화를 우연히 태운다(story #4339 AC7 · 실측) — 안정 참조로 바꾸면 첫 입력이
          // 그 정규화를 끌고 들어와 저장이 난다. 그 의존은 별도 기록(4368 PR), 이 줄은 판정만 바꾼다.
          shouldShow={(args) => shouldShowDesktopBubbleMenu(args)}
          className="flex items-center gap-0.5 rounded-lg border border-border bg-background p-1"
        >
          <BubbleButton
            active={editor.isActive('bold')}
            onClick={() => editor.chain().focus().toggleBold().run()}
            title={`${tEditor('toolbarBold')} (Ctrl+B)`}
          >
            <Bold className="size-ds-icon-sm" />
          </BubbleButton>
          <BubbleButton
            active={editor.isActive('italic')}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            title={`${tEditor('toolbarItalic')} (Ctrl+I)`}
          >
            <Italic className="size-ds-icon-sm" />
          </BubbleButton>
          <BubbleButton
            active={editor.isActive('strike')}
            onClick={() => editor.chain().focus().toggleStrike().run()}
            title={tEditor('toolbarStrikethrough')}
          >
            <Strikethrough className="size-ds-icon-sm" />
          </BubbleButton>
          <BubbleButton
            active={editor.isActive('code')}
            onClick={() => editor.chain().focus().toggleCode().run()}
            title={tEditor('toolbarInlineCode')}
          >
            <Code className="size-ds-icon-sm" />
          </BubbleButton>
          <span className="mx-0.5 h-4 w-px bg-ds-line" />
          <BubbleButton
            active={editor.isActive('link')}
            onClick={() => {
              if (editor.isActive('link')) {
                editor.chain().focus().unsetLink().run();
              } else {
                const url = window.prompt(tEditor('linkUrlPrompt'));
                if (url) editor.chain().focus().setLink({ href: url }).run();
              }
            }}
            // story #3776(1층B) — "링크", docs ns의 기존 toolbarLink 키 재사용.
            title={tEditor('toolbarLink')}
          >
            <Link2 className="size-ds-icon-sm" />
          </BubbleButton>
          <BubbleButton
            active={editor.isActive('highlight')}
            onClick={() => editor.chain().focus().toggleHighlight().run()}
            title={tEditor('toolbarHighlight')}
          >
            <Highlighter className="size-ds-icon-sm" />
          </BubbleButton>
        </BubbleMenu>
        <MobileSelectionMenu editor={editor} />
        </>
      )}

      {/* Editor content — fills remaining height */}
      {viewMode === 'markdown' ? (
        <textarea
          value={rawMarkdown}
          onChange={handleTextareaChange}
          readOnly={!editable}
          className="flex-1 w-full resize-none bg-transparent p-4 font-mono text-base lg:text-sm leading-relaxed outline-none"
          placeholder={labels.placeholder}
        />
      ) : (
        // story #2372 QA 후속(2026-08-01) — #2757과 같은 병(같은 규격의 두 번째 적용 사례,
        // AC7). 아래 안쪽 div가 이 편집기의 «유일한» relative 기준점이자 «유일한» 세로
        // 스크롤 컨테이너였다 — 빈 문서 힌트(L~기존 542)·gutter "+"(551)·삽입 메뉴(569)는
        // «콘텐츠를 따라가는 것이 맞아»(관련 위치가 캐럿·문서 좌표) 그 기준점이 그대로
        // 필요하다(유나 판정 — 이 셋은 병이 아니다, relative를 옮기면 회귀). 반면 DnD 드롭
        // 오버레이는 "세로 스크롤 위치와 무관하게 «보이는 창»을 덮어야" 하는데 같은
        // 기준점(=스크롤하는 그 요소)에 얹혀 있어 스크롤과 함께 그대로 밀렸다(라이브 실측:
        // scrollTop 1200 — 문서의 11% 지점 — 에서 가시비율 0%). 처방은 안쪽 relative를
        // 옮기는 것이 아니라 relative를 «하나 더»(바깥, 스크롤 안 함) 두고 오버레이만 그
        // 밖으로 — #2757(flow-canvas-resize-pane.tsx)에서 쓴 것과 같은 non-clipping wrapper
        // 구조. 드래그 핸들러(onDragEnter/onDragOver/onDragLeave/onDrop)는 안쪽(실제 스크롤
        // 컨테이너)에 그대로 둔다 — 오버레이가 pointer-events-none이라 그 아래 안쪽 div가
        // 여전히 이벤트를 받으므로 드롭 자체는 구조 변경과 무관하게 그대로 동작한다(AC5).
        //
        // ⛔올리베이라군 리뷰(2026-08-01, PR#2760) — 옛 코드는 `flex-1`과 `overflow-y-auto`가
        // «같은 요소»에 있어(flex item 자신이 overflow-y-auto) CSS 명세상 그 요소의
        // `min-height:auto`가 0으로 처리돼(자동 최소 크기가 overflow≠visible일 때만 0이 되는
        // 규칙) 정상적으로 축소됐다. 여기서는 `flex-1`이 바깥(overflow:visible인 채)으로
        // 옮겨져 바깥의 `min-height:auto`가 콘텐츠 높이만큼 살아남을 뻔했다 — 로컬 puppeteer
        // 실측(Tailwind와 같은 border-box 전제)으로 직접 확認: `min-h-0` 없이는 스크롤
        // 컨테이너가 전체 콘텐츠 높이(2016px)만큼 그대로 커져 내부 스크롤이 아예 죽고
        // 편집기 셸을 1748px 밀어낸다. `min-h-0`을 더하면 옛 구조와 동일하게(clientHeight
        // 266·scrollHeight 2016·내부 스크롤 O) 돌아온다 — #2757은 바깥이 «고정 height»였어서
        // 이 함정을 안 만났을 뿐, 같은 규격이라도 축(고정 height ↔ flex-1)이 다르면 같은
        // 처방이 조용히 다른 결과를 낼 수 있다는 것이 이 리뷰의 요지.
        <div className="relative min-h-0 flex-1">
          <div
            ref={editorContentRef as RefObject<HTMLDivElement>}
            onDragEnter={onDragEnter}
            onDragOver={(e) => { if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault(); }}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            className="tiptap-editor-wrapper relative h-full overflow-y-auto p-3 pl-9 touch:pl-12 max-md:pb-[calc(5rem+env(safe-area-inset-bottom))] max-md:min-h-[50vh]"
          >
            <EditorContent editor={editor} className="tiptap-content h-full outline-none" />

            {/* story #3917 — 예전엔 여기에 별도 절대배치 <p>(attachEmptyHint)가 Tiptap
                Placeholder 확장의 CSS ::before 문구와 같은 자리(좌상단)에 겹쳐 그려졌다
                (빈 문서에서 두 문장이 포개짐). "이미지·파일을 끌어다 놓거나" 정보는
                labels.placeholder(위 Placeholder.configure)로 병합해 한 상태=한 안내
                불변식을 지킨다 — 우회(z-index·opacity) 아니라 중복 소스 제거. */}

            {/* gutter "+" — 현재 줄 좌측 거터·항상 표시·클릭 시 이미지/파일 삽입 메뉴. 캐럿
                위치를 따라가는 것이 맞다 — 안쪽 relative 기준 그대로 둔다. */}
            {editable && !connected && gutterTop !== null ? (
              <div
                contentEditable={false}
                className="absolute left-1.5 touch:left-0 z-20"
                style={{ top: gutterTop }}
                onMouseDown={(e) => e.preventDefault()}
              >
                <button
                  ref={insertTriggerRef}
                  type="button"
                  aria-label={tEditor('attachInsertMenu')}
                  {...insertKeys.triggerProps}
                  onKeyDown={insertKeys.onTriggerKeyDown}
                  onClick={(e) => { e.stopPropagation(); setInsertMenuOpen((v) => !v); }}
                  className="flex size-6 touch:size-ds-touch items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <Plus className="size-ds-icon-sm" />
                </button>
                {insertMenuOpen ? (
                  // native-press-allow: a shell around the two menu items that only stops the click from reaching the editor — not a press target itself
                  <div
                    ref={insertMenuRef}
                    {...insertKeys.popoverProps}
                    onKeyDown={insertKeys.onPopoverKeyDown}
                    onClick={(e) => e.stopPropagation()}
                    // story #3007(로드맵 P2·PR-E, L1) — 드롭다운은 floating이라 --elev-overlay.
                    className="absolute left-7 top-0 w-36 overflow-hidden rounded-lg border border-border bg-card p-1 shadow-[var(--elev-overlay)]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={openImagePicker}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 touch:min-h-ds-touch text-left text-sm text-foreground transition-colors hover:bg-muted"
                    >
                      <ImageIcon className="size-ds-icon-sm text-muted-foreground" />
                      {tEditor('attachImage')}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={openFilePicker}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 touch:min-h-ds-touch text-left text-sm text-foreground transition-colors hover:bg-muted"
                    >
                      <Paperclip className="size-ds-icon-sm text-muted-foreground" />
                      {tEditor('attachFile')}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* DnD active-zone 오버레이 — 파일 드래그 중(목업 .dnd.active). pointer-events-none
              으로 실 drop 통과. story #2372 후속 — 바깥(스크롤 안 하는) relative 기준으로
              옮겨 세로 스크롤 위치와 무관하게 «보이는 창»을 덮는다. */}
          {editable && !connected && isDragging ? (
            <div
              data-testid="doc-editor-drop-overlay"
              className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-1.5 rounded-lg border-[1.5px] border-dashed border-info bg-info/10 text-center"
            >
              <span className="flex size-9 items-center justify-center rounded-full bg-info-tint text-foreground">
                <Plus className="size-ds-icon-sm" />
              </span>
              <span className="break-keep text-sm font-semibold text-foreground">{tEditor('attachDropTitle')}</span>
              <span className="break-keep text-xs text-foreground">{tEditor('attachDropHint')}</span>
            </div>
          ) : null}
        </div>
      )}

      {/* 수직 밀도 재설계: 별도 저장 바 제거 → 자동저장 토글·저장 버튼·저장 상태(InlineSaveIndicator)는
          슬림 헤더로 이동(기능 보존·content height 회복). */}

      {/* Mobile sticky bottom toolbar — appears on editor focus in preview mode */}
      {editor && editable && viewMode === 'preview' && (
        <div
          role="toolbar"
          aria-label={labels.toolbar}
          className={`fixed bottom-0 left-0 right-0 z-30 border-t border-border bg-ds-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm transition-transform duration-200 md:hidden ${
            // [SID:4288] 편집기 초점이 빠진 뒤 Tab이 이 도구막대로 들어오면 숨은 채 초점을 받던 것 — 안에 초점이 있으면 보인다.
            isFocused ? 'translate-y-0' : 'translate-y-full pointer-events-none focus-within:translate-y-0 focus-within:pointer-events-auto'
          }`}
        >
          <div className="flex overflow-x-auto items-center gap-1 px-2 py-2" onMouseDown={(e) => e.preventDefault()}>
            <ToolbarButton
              disabled={!editor.can().undo()}
              ariaLabel={labels.undo}
              onClick={() => editor.chain().focus().undo().run()}
            >
              <Undo2 className="size-ds-icon-sm" />
            </ToolbarButton>
            <ToolbarButton
              disabled={!editor.can().redo()}
              ariaLabel={labels.redo}
              onClick={() => editor.chain().focus().redo().run()}
            >
              <Redo2 className="size-ds-icon-sm" />
            </ToolbarButton>
            <Sep />
            <ToolbarButton
              active={editor.isActive('heading', { level: 1 })}
              onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            >
              {labels.h1}
            </ToolbarButton>
            <ToolbarButton
              active={editor.isActive('heading', { level: 2 })}
              onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              {labels.h2}
            </ToolbarButton>
            <Sep />
            <ToolbarButton
              active={editor.isActive('bold')}
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              {labels.bold}
            </ToolbarButton>
            <ToolbarButton
              active={editor.isActive('italic')}
              onClick={() => editor.chain().focus().toggleItalic().run()}
            >
              {labels.italic}
            </ToolbarButton>
            <Sep />
            <ToolbarButton
              active={editor.isActive('bulletList')}
              onClick={() => editor.chain().focus().toggleBulletList().run()}
            >
              {labels.bullet}
            </ToolbarButton>
            <ToolbarButton
              active={editor.isActive('blockquote')}
              onClick={() => editor.chain().focus().toggleBlockquote().run()}
            >
              {labels.quote}
            </ToolbarButton>
            <ToolbarButton
              active={editor.isActive('codeBlock')}
              onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            >
              {labels.code}
            </ToolbarButton>
            <Sep />
            <ToolbarButton onClick={addLink}>
              {labels.link}
            </ToolbarButton>
          </div>
        </div>
      )}
    </div>
  );
}

// [SID:4379] 눌림 상태(aria-pressed)를 부품 테스트로 잠그려 내보낸다.
export function BubbleButton({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      // [SID:4379] 서식은 켜고 끄는 것 — 켜짐을 색으로만 보이던 것을 보조기기에도(눌림 상태).
      aria-pressed={active}
      className={`rounded-md p-1.5 transition-colors touch:min-h-ds-touch touch:min-w-ds-touch ${
        active
          ? 'bg-ds-action-soft text-primary'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground'
      }`}
    >
      {children}
    </button>
  );
}

// story 5111 — the phone's bottom toolbar buttons (and the selection bubble's, for a touch-capable desktop) are a 44 press on a finger: `touch:min-h/min-w-ds-touch` (a mouse keeps the 26 / 28). The row is already a one-line `overflow-x-auto` swipe row; the bar grows 43 → 61, inside the 80 the content reserves (`max-md:pb-20`).
export function ToolbarButton({
  active,
  onClick,
  disabled,
  ariaLabel,
  children,
}: {
  /** [SID:4379] 켜고 끄는 서식이면 켜짐 여부 — 동작 단추(실행 취소 · 다시 실행 · 링크 넣기)는 생략(눌림 상태를 안 알림). */
  active?: boolean;
  onClick: () => void;
  disabled?: boolean;
  ariaLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={active}
      className={`shrink-0 whitespace-nowrap rounded-lg border px-2.5 py-1 text-ds-body transition touch:min-h-ds-touch touch:min-w-ds-touch ${
        disabled
          ? 'cursor-not-allowed border-border bg-card text-muted-foreground opacity-50'
          : active
            ? 'border-ds-action bg-ds-surface-sunk text-primary'
            : 'border-border bg-card text-foreground hover:border-ds-action hover:text-primary'
      }`}
    >
      {children}
    </button>
  );
}

function Sep() {
  return <span className="mx-0.5 h-5 w-px bg-ds-line" />;
}
