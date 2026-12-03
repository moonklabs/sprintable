import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"

import { cn } from "@/lib/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        // story #2969 §2 PR-3(doc proofline-system-layer-2969) — focus를 시트론으로(이
        // 컴포넌트 한정, button.tsx와 동일 문법 — 전역 --ring/proof-blue 무변경).
        // PO AC 리뷰 지적(2026-08-23) — rounded-xl(5.6px)이 남아 있었다. §1.1의 "2xl/3xl만
        // 퇴역"은 일반 규칙이고, §2 input 행의 "크리스프(sm~md)"가 더 구체적인 정본이라
        // 그쪽을 따라 rounded-md(4px)로.
        "h-ds-control touch:h-ds-touch w-full min-w-0 rounded-md border border-input bg-ds-surface px-4 py-2 text-base transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-proof-citron focus-visible:ring-3 focus-visible:ring-proof-citron disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-ds-surface-sunk disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive lg:text-sm dark:bg-ds-surface-sunk dark:disabled:bg-ds-surface-sunk dark:aria-invalid:border-destructive dark:aria-invalid:ring-destructive",
        className
      )}
      {...props}
    />
  )
}

export { Input }
