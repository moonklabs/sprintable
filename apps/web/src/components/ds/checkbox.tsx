'use client';

import { useId, type ReactNode } from 'react';
import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { cn } from '@/lib/utils';
import { DATA_DISABLED_FACE, DATA_DISABLED_INDETERMINATE_FACE } from './disabled-face';
import { Icon } from './icon';

export type CheckboxProps = Omit<CheckboxPrimitive.Root.Props, 'className' | 'children'> & {
  className?: string;
  /** 보이는 이름이 필수다 — 색만으로 «무엇의 체크인지» 말하지 않는다. */
  label: ReactNode;
  /** 이름이 `sr-only`라 라벨 누름이 박스 + 간격(24)뿐인 꼴 — 폰에서만 누름을 44 폭으로 넓힌다(레이아웃은 안 밀림). 이름이 보이는 꼴은 이미 줄 전체라 안 넓힌다(옆 링크와 겹치지 않게). */
  labelHidden?: boolean;
};

/**
 * UI-3(a9d56577) Checkbox — doc v0.3 #22. 16px · 경계 `line-control`(3:1) · 켬 = `action` 면 + 체크 / 일부 = 가로선(색만으로 안 읽힘) · 초점 링 · 비활성 = 점선 + `ink-3`.
 * 키보드는 날것 checkbox와 같다: 스페이스로만 켜고 끈다(Base UI는 span 뿌리라 엔터도 «누름»으로 처리해 켜 버리므로 엔터는 건너뛴다 — 현행 `ui/checkbox`와 같은 약속).
 * 누름 영역은 이름까지 포함한 줄 전체(최소 높이 28 · 폰 44).
 */
export function Checkbox({ label, labelHidden = false, className, onKeyDown, ...props }: CheckboxProps) {
  // Base UI 뿌리는 span role=checkbox라 감싼 <label>이 이름을 주지 못한다(axe aria-toggle-field-name) — 이름 글에 id를 달아 뿌리가 aria-labelledby로 가리킨다.
  const labelId = useId();
  return (
    <label data-slot="ds-checkbox-field" className={cn('inline-flex min-h-ds-control-sm cursor-pointer items-center gap-2 text-ds-body text-ds-ink touch:min-h-ds-touch has-data-disabled:cursor-not-allowed has-data-disabled:text-ds-ink-3', labelHidden && 'touch:relative touch:after:absolute touch:after:inset-y-0 touch:after:-inset-x-2.5', className)}>
      <CheckboxPrimitive.Root
        data-slot="ds-checkbox"
        aria-labelledby={labelId}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === 'Enter') event.preventBaseUIHandler();
        }}
        className={`${labelHidden ? 'touch:relative touch:z-1 ' : ''}inline-flex size-4 shrink-0 items-center justify-center rounded-ds-tag border border-ds-line-control bg-ds-surface-sunk text-ds-on-action outline-none focus-visible:ring-2 focus-visible:ring-ds-action focus-visible:ring-offset-1 focus-visible:ring-offset-ds-background data-checked:border-ds-action data-checked:bg-ds-action data-indeterminate:border-ds-action data-indeterminate:bg-ds-action data-disabled:cursor-not-allowed ${DATA_DISABLED_FACE} ${DATA_DISABLED_INDETERMINATE_FACE} aria-invalid:border-ds-failed data-disabled:aria-invalid:border-ds-failed data-disabled:data-checked:aria-invalid:border-ds-failed data-disabled:data-indeterminate:aria-invalid:border-ds-failed`}
        {...props}
      >
        <CheckboxPrimitive.Indicator data-slot="ds-checkbox-indicator" className="flex items-center justify-center" render={(p, state) => <span {...p}>{state.indeterminate ? <Icon name="remove" size={12} /> : <Icon name="check" size={12} />}</span>} />
      </CheckboxPrimitive.Root>
      {/* 호출자가 `aria-label`을 주면(같은 보이는 글이 줄마다 있는 표 — «꼭 채워야 해요») 그 글이 이름이다: 뿌리의 aria-labelledby(우리 이름 span이든 Base UI가 스스로 가리키는 바깥 <label>이든)가 aria-label을 이름 계산에서 가리므로(5064 W2~W3a: 변수마다 이름이 «꼭 채워야 해요» 하나였다), 이름 span 안에서 보이는 글을 보조기술에서 숨기고 aria-label을 sr-only로 둔다 — 어느 쪽이 가리켜도 이름은 같다. 이름은 보이는 글을 품어야 한다(WCAG 2.5.3). */}
      <span id={labelId}>
        <span aria-hidden={props['aria-label'] ? true : undefined}>{label}</span>
        {props['aria-label'] ? <span className="sr-only">{props['aria-label']}</span> : null}
      </span>
    </label>
  );
}
