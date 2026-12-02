'use client';

import { useMemo, useState } from 'react';
import { Archive, ChevronDown, ChevronRight, Folder as FolderIcon, FolderPlus, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { useTreeExpanded } from '@/components/docs/use-tree-expanded';
import type { Folder } from '@/lib/storage/types';

interface StorageFolderTreeProps {
  folders: Folder[];
  selectedFolderId: string | null;
  onSelectFolder: (id: string | null) => void;
  projectId: string | undefined;
  projectName: string | undefined;
  folderSearch: string;
  onFolderSearchChange: (value: string) => void;
  // story #1939: 루트 레벨 폴더 생성(하위 폴더 생성은 후속 — BE는 parent_id 이미 지원).
  // 성공 시 true, 실패(409 중복 등) 시 에러 메시지 문자열을 돌려줘 인라인 폼이 계속 열려있게 한다.
  onCreateFolder: (name: string) => Promise<{ ok: true } | { ok: false; errorMessage: string }>;
}

interface FolderNodeProps {
  folder: Folder;
  childrenByParent: Map<string, Folder[]>;
  depth: number;
  selectedFolderId: string | null;
  onSelectFolder: (id: string | null) => void;
  isExpanded: (id: string) => boolean;
  toggleExpanded: (id: string) => void;
}

function FolderNode({
  folder,
  childrenByParent,
  depth,
  selectedFolderId,
  onSelectFolder,
  isExpanded,
  toggleExpanded,
}: FolderNodeProps) {
  const children = childrenByParent.get(folder.id) ?? [];
  const hasChildren = children.length > 0;
  const expanded = isExpanded(folder.id);
  const selected = selectedFolderId === folder.id;

  // story #2590(TIER3) — tint 위 계열색 글자는 text-ds-ink(#2420 규칙, 이 파일 3곳 동형).
  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        // [SID:4380] 하위 폴더 펼침은 화살표(마우스 전용)에만 있어 키보드로 못 펼쳤고 상태도 안 알렸다 → 행이 펼침 상태를 알리고 → / ← 로 펼치고 접는다.
        aria-expanded={hasChildren ? expanded : undefined}
        onClick={() => onSelectFolder(folder.id)}
        onKeyDown={(e) => {
          if (hasChildren && ((e.key === 'ArrowRight' && !expanded) || (e.key === 'ArrowLeft' && expanded))) {
            e.preventDefault();
            toggleExpanded(folder.id);
            return;
          }
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectFolder(folder.id);
          }
        }}
        className={cn(
          // [SID:4380 · 유나] 초점은 제품 링(안쪽으로 그려 사이드바 스크롤에 안 잘림) — 배경만 바꾸던 초점은 대비 1.05~1.15로 안 보였고
          // 고른 행의 고름 색(bg-ds-action-soft)을 덮어 키보드로 서 있으면 고름이 사라졌다.
          // story 5113 — a finger press is 44 tall on a phone (`touch:`; a mouse keeps the 28 row).
          'flex cursor-pointer select-none items-center gap-[7px] rounded-sm px-2 py-[6px] text-xs text-ds-ink touch:min-h-ds-touch focus-visible:-outline-offset-2',
          selected ? 'bg-ds-action-soft font-semibold text-ds-ink' : 'hover:bg-ds-surface-high',
        )}
      >
        <span
          // story 5113 — the fold arrow is its own press inside the row (it stops the row's «pick the folder»): on a phone its hand area is 44 × 44 from the row's
          // left edge, while the 16 px drawn arrow (kept at its old spot by `justify-items-start` + `pl-2`) and the layout stay where they were (negative margins give back the extra width; -my gives back the height).
          // The folder icon right after it lies under the box's right 13 px: on a phone it lets taps through (`touch:pointer-events-none` below), so the whole 44 folds.
          className="grid w-ds-icon-sm place-items-center text-xs opacity-55 touch:-ml-2 touch:-mr-5 touch:-my-1.5 touch:h-ds-touch touch:w-ds-touch touch:justify-items-start touch:pl-2"
          aria-hidden="true"
          onClick={(e) => {
            if (hasChildren) {
              e.stopPropagation();
              toggleExpanded(folder.id);
            }
          }}
        >
          {hasChildren ? (expanded ? <ChevronDown className="size-ds-icon-sm" /> : <ChevronRight className="size-ds-icon-sm" />) : null}
        </span>
        <span className="grid size-ds-icon-sm place-items-center opacity-80 touch:pointer-events-none">
          <FolderIcon className="size-ds-icon-sm" />
        </span>
        <span className="truncate">{folder.name}</span>
      </div>

      {hasChildren && expanded ? (
        <div className="ml-[14px] border-l border-ds-line pl-1">
          {children.map((child) => (
            <FolderNode
              key={child.id}
              folder={child}
              childrenByParent={childrenByParent}
              depth={depth + 1}
              selectedFolderId={selectedFolderId}
              onSelectFolder={onSelectFolder}
              isExpanded={isExpanded}
              toggleExpanded={toggleExpanded}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function StorageFolderTree({
  folders,
  selectedFolderId,
  onSelectFolder,
  projectId,
  projectName,
  folderSearch,
  onFolderSearchChange,
  onCreateFolder,
}: StorageFolderTreeProps) {
  const t = useTranslations('storage');
  const { isExpanded, toggleExpanded } = useTreeExpanded(projectId);

  // story #1939: 인라인 생성 폼 — 팝오버 대신 트리 패널 안에 그대로 펼쳐서(뷰포트 clamp 필요 0,
  // #1942 결함 클래스 회피) 이름 입력 → 제출. 실패(409 등)는 폼을 닫지 않고 에러만 보여준다.
  const [creating, setCreating] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const startCreating = () => {
    setCreating(true);
    setNewFolderName('');
    setCreateError(null);
  };
  const cancelCreating = () => {
    setCreating(false);
    setNewFolderName('');
    setCreateError(null);
  };
  const submitCreate = async () => {
    const name = newFolderName.trim();
    if (!name) {
      setCreateError(t('newFolderEmptyError'));
      return;
    }
    setSubmitting(true);
    setCreateError(null);
    const result = await onCreateFolder(name);
    setSubmitting(false);
    if (result.ok) {
      setCreating(false);
      setNewFolderName('');
    } else {
      setCreateError(result.errorMessage);
    }
  };

  const { roots, childrenByParent } = useMemo(() => {
    const byParent = new Map<string, Folder[]>();
    const ids = new Set(folders.map((f) => f.id));
    const rootList: Folder[] = [];
    for (const f of folders) {
      if (f.parent_id && ids.has(f.parent_id)) {
        const arr = byParent.get(f.parent_id) ?? [];
        arr.push(f);
        byParent.set(f.parent_id, arr);
      } else {
        rootList.push(f);
      }
    }
    return { roots: rootList, childrenByParent: byParent };
  }, [folders]);

  const query = folderSearch.trim().toLowerCase();
  const filtered = useMemo(
    () => (query ? folders.filter((f) => f.name.toLowerCase().includes(query)) : []),
    [folders, query],
  );

  return (
    <aside className="flex min-h-0 w-full flex-col border-r border-ds-line bg-ds-surface">
      {/* 프로젝트 필터(어포던스 — 전환은 앱 레벨 switcher 담당) */}
      <div className="px-3 pb-2 pt-3">
        {/* story 5113 — it never had a press handler (the switch lives in the app-level switcher), so it is a plain box, not a button that looks pressable and does nothing — and it no longer draws the ⌄ that said «press to open». */}
        <div className="flex w-full items-center gap-2 rounded-[0.5rem] border border-ds-line bg-ds-surface px-[10px] py-2 text-xs text-ds-ink">
          {/* story #2023 ⓑ: 상태 점=L5, 브랜드 아님 */}
          <span className="size-2 shrink-0 rounded-full bg-ds-action" />
          <span className="truncate">{projectName ?? 'Sprintable'}</span>
        </div>
      </div>

      {/* 폴더 검색 + 새 폴더 */}
      <div className="mx-3 mb-1.5 flex items-center gap-1.5">
        {/* [SID:4380 · 유나] 안의 input은 outline-none — 초점은 감싸는 상자의 제품 링(focus-within)으로 보인다(예전엔 글자 커서뿐). */}
        <div className="flex min-w-0 flex-1 items-center gap-[7px] rounded-ds-control border border-ds-line-control bg-ds-surface-sunk px-[9px] py-[7px] text-xs text-ds-ink-3 focus-within:border-ds-ink-2">
          <Search className="size-ds-icon-sm shrink-0 opacity-60" />
          <input
            value={folderSearch}
            onChange={(e) => onFolderSearchChange(e.target.value)}
            placeholder={t('folderSearchPlaceholder')}
            className="w-full min-w-0 bg-transparent text-base lg:text-xs text-ds-ink outline-none placeholder:text-ds-ink-3"
          />
        </div>
        <button
          type="button"
          aria-label={t('newFolderAction')}
          title={t('newFolderAction')}
          onClick={startCreating}
          className="grid size-[30px] touch:size-ds-touch shrink-0 place-items-center rounded-[0.5rem] text-ds-ink-3 hover:bg-ds-surface-high hover:text-ds-ink"
        >
          <FolderPlus className="size-ds-icon-sm" />
        </button>
      </div>

      {/* 새 폴더 인라인 폼 — 팝오버 아님(뷰포트 clamp 불요), 트리 패널 내부 고정폭에 그대로 렌더 */}
      {creating ? (
        <div className="mx-3 mb-1.5 space-y-1.5 rounded-[0.5rem] border border-ds-line bg-ds-surface p-2">
          <input
            autoFocus
            value={newFolderName}
            onChange={(e) => { setNewFolderName(e.target.value); if (createError) setCreateError(null); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); void submitCreate(); }
              if (e.key === 'Escape') { e.preventDefault(); cancelCreating(); }
            }}
            placeholder={t('newFolderPlaceholder')}
            disabled={submitting}
            className="w-full min-w-0 rounded-md border border-ds-line bg-ds-surface px-2 py-1.5 text-base lg:text-xs text-ds-ink outline-none focus-visible:ring-1 focus-visible:ring-ds-action disabled:opacity-60"
          />
          {createError ? <p className="text-xs text-ds-failed" role="alert" aria-live="assertive" aria-atomic="true">{createError}</p> : null}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={cancelCreating}
              disabled={submitting}
              className="rounded-md px-2 py-1 text-xs text-ds-ink-3 touch:min-h-ds-touch touch:min-w-ds-touch hover:bg-ds-surface-high disabled:opacity-60"
            >
              {t('newFolderCancel')}
            </button>
            <button
              type="button"
              onClick={() => void submitCreate()}
              disabled={submitting}
              className="rounded-ds-control bg-ds-action px-2 py-1 text-ds-small font-semibold text-ds-on-action touch:min-h-ds-touch touch:min-w-ds-touch hover:brightness-95 disabled:opacity-60"
            >
              {t('newFolderConfirm')}
            </button>
          </div>
        </div>
      ) : null}

      {/* 트리 */}
      <div className="min-h-0 flex-1 overflow-auto px-2 py-1">
        {/* 전체 자산 (folderId null) */}
        <div
          role="button"
          tabIndex={0}
          aria-pressed={selectedFolderId === null}
          onClick={() => onSelectFolder(null)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectFolder(null);
            }
          }}
          // [SID:4380 · PO] 나무 행과 같은 초점 규칙(제품 링 안쪽 · 고름 색 유지) — 아래 평면 목록 행도 같다.
          className={cn(
            'flex cursor-pointer select-none items-center gap-[7px] rounded-sm px-2 py-[6px] text-xs touch:min-h-ds-touch focus-visible:-outline-offset-2',
            selectedFolderId === null ? 'bg-ds-action-soft font-semibold text-ds-ink' : 'text-ds-ink hover:bg-ds-surface-high',
          )}
        >
          <span className="w-[14px]" />
          <span className="grid size-ds-icon-sm place-items-center opacity-80">
            <Archive className="size-ds-icon-sm" />
          </span>
          <span className="truncate">{t('allAssets')}</span>
        </div>

        {query
          ? filtered.map((f) => (
              <div
                key={f.id}
                role="button"
                tabIndex={0}
                aria-pressed={selectedFolderId === f.id}
                onClick={() => onSelectFolder(f.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectFolder(f.id);
                  }
                }}
                className={cn(
                  'flex cursor-pointer select-none items-center gap-[7px] rounded-sm px-2 py-[6px] text-xs touch:min-h-ds-touch focus-visible:-outline-offset-2',
                  selectedFolderId === f.id ? 'bg-ds-action-soft font-semibold text-ds-ink' : 'text-ds-ink hover:bg-ds-surface-high',
                )}
              >
                <span className="w-[14px]" />
                <span className="grid size-ds-icon-sm place-items-center opacity-80">
                  <FolderIcon className="size-ds-icon-sm" />
                </span>
                <span className="truncate">{f.name}</span>
              </div>
            ))
          : roots.map((folder) => (
              <FolderNode
                key={folder.id}
                folder={folder}
                childrenByParent={childrenByParent}
                depth={0}
                selectedFolderId={selectedFolderId}
                onSelectFolder={onSelectFolder}
                isExpanded={isExpanded}
                toggleExpanded={toggleExpanded}
              />
            ))}
      </div>
    </aside>
  );
}
