'use client';

import { Slider as SliderPrimitive } from '@base-ui/react/slider';
import { cn } from '@/lib/utils';
import { DATA_DISABLED_FACE } from './disabled-face';

export interface SliderProps {
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  /** 손잡이의 접근성 이름 — 필수(보이는 이름은 `Field`가 붙이지만 손잡이는 `input[type=range]`라 스스로 이름이 있어야 읽힌다). */
  'aria-label': string;
  disabled?: boolean;
  className?: string;
}

/**
 * story 5242 — Slider: 줄 위의 손잡이 하나로 숫자 한 개를 고른다(걸음 `step` 단위). 줄 = `line-control` · 채운 부분 = `action` · 손잡이 = 칸과 같은 경계 · 초점 링.
 * 키보드: 방향키 ±step · Home · End는 Base UI 몫. 누름 영역은 손잡이가 아니라 줄 전체 높이(폰 44).
 */
export function Slider({ value, onChange, min, max, step = 1, 'aria-label': ariaLabel, disabled, className }: SliderProps) {
  return (
    <SliderPrimitive.Root
      data-slot="ds-slider"
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onValueChange={(v) => onChange(Array.isArray(v) ? (v[0] ?? min) : v)}
      className={cn('flex w-full min-w-0 flex-col', className)}
    >
      <SliderPrimitive.Control className={cn('flex h-ds-control w-full min-w-0 touch:h-ds-touch cursor-pointer items-center', `data-disabled:cursor-not-allowed ${DATA_DISABLED_FACE}`)}>
        <SliderPrimitive.Track className="relative h-1 w-full min-w-0 rounded-full bg-ds-line-control">
          <SliderPrimitive.Indicator className="rounded-full bg-ds-action" />
          <SliderPrimitive.Thumb
            aria-label={ariaLabel}
            className="size-4 rounded-full border border-ds-action bg-ds-surface-sunk outline-none focus-visible:ring-2 focus-visible:ring-ds-action focus-visible:ring-offset-1 focus-visible:ring-offset-ds-background"
          />
        </SliderPrimitive.Track>
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}
