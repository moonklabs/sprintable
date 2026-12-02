"use client"

import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"
import { Slot } from "@radix-ui/react-slot"
const buttonVariants = cva(
  // story #2969 §2 PR-1(doc proofline-system-layer-2969) — focus 링을 시트론으로(버튼 시그니처,
  // 이 컴포넌트 한정 — 전역 --ring/proof-blue는 무변경). radius는 PR-T(#2969 PR-T)의
  // --radius 토큰 하향(0.625rem→0.25rem)을 그대로 상속(rounded-md=calc 파생, 이 파일 무편집).
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-proof-citron focus-visible:ring-3 focus-visible:ring-proof-citron active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive dark:aria-invalid:border-destructive dark:aria-invalid:ring-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-ds-icon-sm",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-ds-ink-2",
        outline:
          "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-ds-surface-sunk dark:hover:bg-ds-surface-sunk",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-ds-surface-high aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-ds-surface-high",
        // story #2419 — rest 상태 bg-destructive-tint 위 text-destructive는 3.97(AA 4.5 미달).
        // story #2420 v3 — text-foreground로 교체(정의 시점 검증은
        // scripts/verify-tint-foreground-contrast.ts). story #2420 AC4/AC7(사용처 스윕) — rest
        // 배경을 ad-hoc 알파(/10·hover /20·dark /20·/30)에서 불투명 토큰 bg-destructive-tint로
        // 통일. --foreground·--destructive-tint 둘 다 테마별 값이라 dark: 짝이 필요 없다. hover
        // 진해짐("눌릴 것 같다")은 새 알파 대신 brightness-95 — StatusBadge(interactive) 관례 동형.
        destructive:
          "bg-destructive-tint text-foreground hover:brightness-95 focus-visible:border-destructive focus-visible:ring-destructive dark:focus-visible:ring-destructive",
        link: "text-primary underline-offset-4 hover:underline",
        // story #2969 §2 PR-1 — shadow-sm 제거(§1.2: 인라인 표면은 그림자 대신 라인/색).
        // 이 자리는 "색"으로 대응 — hover:bg-ds-ink-2(기존)이 이미 그 축을 맡고 있어
        // 별도 hairline 없이 이 변경만으로 §1.2 원칙을 만족한다(신규 색 발명 없음).
        hero: "bg-primary text-primary-foreground hover:bg-ds-ink-2",
        glass: "border border-input bg-background hover:bg-accent hover:text-accent-foreground",
      },
      // story 5099 — the PRESS floor is the phone's: default · lg · icon · icon-lg are the desktop control height 40 on a mouse (`h-ds-control` · `size-ds-control` — the same value as the ds Button) and 44 on a finger (`touch:`). They used to be
      // `h-9 min-h-11 min-w-11` / `size-11`: a 36 that every pointer got lifted to 44. xs · sm · icon-xs · icon-sm are the dense sizes: they keep their own small size on a mouse (24 · 28 · 24 · 28) and, since story 5105, are a 44 press on a finger too (`touch:min-h-ds-touch touch:min-w-ds-touch` · `touch:size-ds-touch`).
      size: {
        default:
          "h-ds-control touch:min-h-ds-touch touch:min-w-ds-touch gap-1.5 px-3 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 touch:min-h-ds-touch touch:min-w-ds-touch gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 touch:min-h-ds-touch touch:min-w-ds-touch gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-editorial-ui in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-ds-icon-sm",
        lg: "h-ds-control touch:min-h-ds-touch touch:min-w-ds-touch gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-ds-control touch:size-ds-touch",
        "icon-xs":
          "size-6 touch:size-ds-touch rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 touch:size-ds-touch rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-ds-control touch:size-ds-touch",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  if (asChild) {
    return (
      <Slot
        data-slot="button"
        className={cn(buttonVariants({ variant, size, className }))}
        {...props}
      />
    )
  }

  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
