'use client';

import { firstGraphemes } from '@/lib/first-graphemes';
import type { ComponentProps } from 'react';
import { Check, ChevronDown, Loader2, Plus, Settings } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { SidebarMenuButton } from '@/components/ui/sidebar';

/**
 * story 5233 (the project switcher taken apart): the SEEN parts of the project switcher, written once, with no hook and no request — they draw only the values they are given.
 * The list column's `UnifiedSwitcher` and the top bar's `SwitcherMenuContent` give them the hook's state; the window of a second computer and the phone's web give them the
 * person's own projects (`GET /api/projects`). A piece whose value (or whose handler) is not given is not drawn — a line that does nothing when pressed never exists.
 * The words come in as `labels` (the part reads no context of its own).
 */

export function OrgInitial({ name }: { name: string }) {
  return (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-sm bg-brand text-micro font-semibold text-brand-foreground">
      {firstGraphemes(name, 1).toUpperCase()}
    </span>
  );
}

/**
 * The face of the trigger line: the organization's initial · the organization's name (primary) over the project's name (secondary) · the chevron. With no organization name
 * (a window that does not know it) the project's name is the one line, without the initial.
 */
export function SwitcherTriggerFace({ orgName, projectName }: { orgName?: string | null; projectName?: string | null }) {
  return (
    <>
      {orgName ? <OrgInitial name={orgName} /> : null}
      {/* story c4980e70(조직 헤더 1급화): 조직명=primary(굵게)·프로젝트명=secondary로 emphasis 전도 —
          기존엔 조직명이 10px 보조 라벨이라 "조직명 부재"처럼 읽혔다(doc §1 ①). */}
      <span className="flex min-w-0 flex-1 flex-col truncate text-left">
        {orgName ? (
          <span className="truncate text-ds-body font-semibold text-foreground leading-tight">
            {orgName}
          </span>
        ) : null}
        {/* 0746: 전환 중에는 옛 org의 프로젝트명을 숨겨 "새 org + 옛 프로젝트" 깜빡임(leak처럼 보임)을 차단 — the caller gives no name while pending */}
        {projectName ? (
          orgName ? (
            <span className="truncate text-ds-small font-medium text-muted-foreground leading-tight">
              {projectName}
            </span>
          ) : (
            <span className="truncate text-ds-body font-semibold text-ds-ink leading-tight">
              {projectName}
            </span>
          )
        ) : null}
      </span>
      <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
    </>
  );
}

/**
 * The trigger's frame: the sidebar's large menu button around the face — the list column's switcher and the stories cell press the same one. What only one of them needs (a name for the
 * press, a test id, the list column's own `className`) comes in as extra props / `className`; `disabled` shuts the press (the list column while an organization switches).
 */
export function SwitcherTrigger({ orgName, projectName, disabled, className, ...rest }: { orgName?: string | null; projectName?: string | null; disabled?: boolean } & Omit<ComponentProps<typeof SidebarMenuButton>, 'size' | 'children' | 'disabled'>) {
  return (
    <DropdownMenuTrigger
      disabled={disabled}
      render={
        <SidebarMenuButton size="lg" className={cn('h-auto min-h-ds-control-xl w-full', className)} {...rest}>
          <SwitcherTriggerFace orgName={orgName} projectName={projectName} />
        </SidebarMenuButton>
      }
    />
  );
}

/**
 * The menu's frame: the width (at least 16rem, as wide as its lines) and the place (under the trigger, 4px off) — one frame for the list column's menu, the top bar's crumbs and the stories cell.
 * What only the desktop app's top bar needs (not being a window-drag area) comes in as `className`.
 */
export function SwitcherMenuFrame({ align = 'start', className, children }: { align?: 'start' | 'center' | 'end'; className?: string; children: React.ReactNode }) {
  return (
    <DropdownMenuContent className={cn('w-auto min-w-64', className)} align={align} side="bottom" sideOffset={4}>
      {children}
    </DropdownMenuContent>
  );
}

export interface SwitcherProjectLine { projectId: string; projectName: string }

/**
 * The menu's first group — the organization's project lines (a check on the current one). Optional pieces: the organization's name header (`orgName`) with its settings gear
 * (`onOrgSettings`, drawn only under a header), the loading line (`loading`), and the «새 프로젝트» line (`onNewProject`).
 */
export function SwitcherProjectGroup({ orgName, projects, currentProjectId, loading = false, disabled = false, labels, onPick, onOrgSettings, onNewProject }: {
  orgName?: string | null;
  projects: readonly SwitcherProjectLine[];
  currentProjectId?: string | null;
  loading?: boolean;
  disabled?: boolean;
  /** the words of the three pieces that have words: the loading line, the gear's name, the «새 프로젝트» line (given by the caller, who owns the language) */
  labels: { loading: string; orgSettings: string; newProject: string };
  onPick: (projectId: string) => void;
  onOrgSettings?: () => void;
  onNewProject?: () => void;
}) {
  return (
    <DropdownMenuGroup>
      {orgName ? (
        <div className="flex items-center justify-between px-2 py-1.5">
          <DropdownMenuLabel className="p-0 text-editorial-meta font-semibold text-muted-foreground uppercase tracking-wide">
            <span className="flex items-center gap-1.5">
              <OrgInitial name={orgName} />
              {orgName}
            </span>
          </DropdownMenuLabel>
          {onOrgSettings ? (
            <button
              type="button"
              onClick={onOrgSettings}
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={labels.orgSettings}
            >
              <Settings className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      ) : null}
      {/* story #2093 후속 — the caller gives the project lines of the organization it just read (the canon), not a raw prop that can belong to another one. */}
      {loading && (
        <div className="flex items-center gap-2 px-5 py-1.5 text-sm text-muted-foreground">
          <Loader2 className="size-ds-icon-sm animate-spin" />
          <span>{labels.loading}</span>
        </div>
      )}
      {projects.map((project) => (
        <DropdownMenuItem
          key={project.projectId}
          disabled={disabled}
          className="pl-5"
          onClick={() => onPick(project.projectId)}
        >
          <span className="flex-1 truncate text-sm">{project.projectName}</span>
          {project.projectId === currentProjectId && (
            <Check className="size-ds-icon-sm shrink-0 text-primary" />
          )}
        </DropdownMenuItem>
      ))}
      {onNewProject ? (
        <DropdownMenuItem className="pl-5 text-muted-foreground" onClick={onNewProject}>
          <Plus className="size-ds-icon-sm" />
          <span className="text-sm">{labels.newProject}</span>
        </DropdownMenuItem>
      ) : null}
    </DropdownMenuGroup>
  );
}
