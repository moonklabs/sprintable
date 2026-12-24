'use client';

import { Children, cloneElement, Fragment, isValidElement, useEffect, useRef, type ElementType, type HTMLAttributes, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '@/lib/utils';

type ListRowBase = Omit<HTMLAttributes<HTMLElement>, 'title'> & {
  /** 앞 자리(Avatar 등). */
  leading?: ReactNode;
  /** 앞 자리 칸의 클래스(예: 줄마다 제목이 같은 x에서 시작하게 하는 고정 폭 `sm:w-[7.5rem]`) — 폭 값은 화면마다 다르니 화면이 상수로 주고, 메커니즘만 여기 한 곳(4911). 기본 `shrink-0`은 그대로. */
  leadingClassName?: string;
  /** 둘째 줄(고정폭) — 시각 · 번호 · 한 마디. */
  subtitle?: ReactNode;
  /** 오른쪽 행동 · 상태(Button · Chip …). */
  trailing?: ReactNode;
  selected?: boolean;
  /** 줄 전체를 누르는 줄 — 주면 바깥 요소가 type="button"인 진짜 button 요소(왼쪽 정렬 · 전체 폭 · ds 포커스 링 · 키보드는 단추가 맡는다: 손 role · onKeyDown 없음)이고 title · subtitle · leading · trailing은 그대로 그린다. `trailing`에는 누를 수 없는 것만(Chip · 글 — 단추 안 단추는 HTML이 아니라서 개발 중 console.error). 안 주면 지금과 글자 그대로. `asChild`와 같이 쓰지 않는다(그쪽은 자식이 단추). */
  onPress?: () => void;
  /** 줄 높이 — 기본 56, `compact` 40(236px 레일 같은 좁은 목록), `chat` 60(대화 목록 줄: 아바타 32 · 이름 14 Medium · 미리보기 13 — story 5048 ②b → 채팅 밀도 11-27: 88 → 60). 폰(coarse 포인터)은 모두 누름 영역 44 이상. */
  density?: 'default' | 'compact' | 'chat';
};
type ListRowNeeds = { needsHand?: false; needsHandLabel?: never } | { needsHand: true; /** 화면에 안 보이는 이름(예: «내 손이 필요»). 줄 옆줄(막대)은 없다 — 보이는 뜻은 그 줄이 든 «내 손이 필요해요» 묶음 머리와 줄의 칩(색 + 글)이 싣고(5158), 이 이름은 읽어 주는 쪽을 위한 것. */ needsHandLabel: string };
type ListRowShape =
  | { asChild?: false; title: ReactNode }
  /** 링크 · 단추 요소를 그대로 줄로 쓴다(자식 하나 — 자식 안에서 제목을 그린다). */
  | { asChild: true; title?: never; children: ReactElement };

export type ListRowProps = ListRowBase & ListRowNeeds & ListRowShape;

/**
 * UI-3(a9d56577) ListRow — doc §4 #8. 최소 높이 56 · 앞 자리 + 제목 둘째 줄 + 오른쪽 행동. 호버 · 선택 · 손 필요.
 * 줄 전체가 누를 수 있으면 `asChild`로 링크 · 단추 요소를 줄로 쓰고, 오른쪽 행동은 따로 눌린다.
 */
export function ListRow({ leading, leadingClassName, title, subtitle, trailing, needsHand = false, needsHandLabel, selected = false, density = 'default', asChild = false, onPress, className, children, ...props }: ListRowProps) {
  const pressRef = useRef<HTMLElement | null>(null);
  const press = onPress && !asChild ? onPress : undefined;
  useEffect(() => {
    if (press && process.env.NODE_ENV !== 'production' && pressRef.current?.querySelector('a[href], button, input, select, textarea, [role="button"], [tabindex]')) {
      console.error('[ListRow] a row pressed as a whole (onPress) holds an interactive element — a button inside a button is not HTML. Put only Chip · text in `trailing`.');
    }
  });
  // Fragment는 props를 받지 못해 모양 · 의미가 새므로 거부한다(타입도 요소만 받는다).
  if (asChild && (!isValidElement(children) || children.type === Fragment)) return null;
  // ds 프리미티브 자신의 누르는 줄 = 진짜 단추 요소(raw-button 가드는 이 «문자열로 고른 요소»를 못 본다 — 그래서 여기에 적어 둔다).
  const Comp: ElementType = asChild ? Slot : press ? 'button' : 'div';
  const pressProps = press ? { type: 'button' as const, onClick: (e: MouseEvent<HTMLElement>) => { props.onClick?.(e); press(); } } : null;
  const needsHandCue = needsHand && needsHandLabel ? <span className="sr-only">{needsHandLabel}</span> : null;
  // asChild: 자식 요소가 자기 안에서 줄을 그린다 — 손 필요 이름은 그 자식 안 맨 앞에 끼워 넣는다.
  const slotted = asChild && isValidElement(children)
    ? cloneElement(Children.only(children) as ReactElement<{ children?: ReactNode }>, undefined, needsHandCue, (children as ReactElement<{ children?: ReactNode }>).props.children)
    : children;
  const body = (
    <>
      {needsHandCue}
      {leading ? <div data-slot="ds-list-row-leading" className={cn('shrink-0', leadingClassName)}>{leading}</div> : null}
      <div className="min-w-0 flex-1 basis-24">
        <div className={cn('truncate text-ds-ink', density === 'chat' ? 'text-ds-body' : 'text-ds-body font-semibold')}>{title}</div>
        {subtitle ? <div data-slot="ds-list-row-subtitle" className={cn('truncate font-sans tabular-nums text-ds-ink-3', density === 'chat' ? 'text-ds-small' : 'text-ds-mono-md')}>{subtitle}</div> : null}
      </div>
      {/* `relative`: the right-hand presses (a status · «⋯») stand ABOVE a press laid over the whole row by a title link's `::after` (a stretched link — the agents' rows on a phone, the attention queue's rows): a positioned box later in the order paints above an earlier positioned one; nothing is drawn differently. A row whose trailing box has no press of its own must then make the BOX `pointer-events-none` (the `ds-list-row-trailing` slot) so a click on it still reaches the row's link (attention-queue-view). */}
      {trailing ? <div data-slot="ds-list-row-trailing" className="relative ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">{trailing}</div> : null}
    </>
  );
  return (
    <Comp
      data-slot="ds-list-row"
      data-needs-hand={needsHand || undefined}
      data-density={density}
      aria-current={selected || undefined}
      ref={press ? pressRef : undefined}
      className={cn(
        'relative flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ds-line px-4 text-left outline-none transition-colors duration-(--ds-duration-fast) motion-reduce:transition-none',
        'hover:bg-ds-surface-soft focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ds-action',
        density === 'compact' && 'min-h-ds-control py-ds-1 touch:min-h-ds-touch',
        density === 'chat' && 'min-h-ds-chat-row py-ds-2 touch:min-h-ds-touch',
        density === 'default' && 'min-h-ds-row py-ds-2',
        selected && 'bg-ds-surface-high hover:bg-ds-surface-high', // 고른 줄의 면은 그대로(탐색 줄 NavRow가 이 면을 입는다 — C1) · 5158: 올려놓음(soft)이 고름보다 옅으니 고른 줄 위에 올려도 고른 면이 그대로여야 한다
        press && 'w-full cursor-pointer',
        className,
      )}
      {...props}
      {...pressProps}
    >
      {asChild ? (slotted as ReactNode) : body}
    </Comp>
  );
}
