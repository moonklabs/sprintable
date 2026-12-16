'use client';

import type { ComponentProps } from 'react';
import { Input as InputPrimitive } from '@base-ui/react/input';
import { cn } from '@/lib/utils';
import { DISABLED_INPUT_FACE } from './disabled-face';
import { FIELD_FOCUS } from './field-focus';

// 글자 크기: 폰(기본)은 16px(text-base) — iOS Safari는 16px 미만 입력칸을 누르면 화면을 확대한다(story #4410, 현행 `ui/input`과 같은 규칙). lg 이상은 본문 14(ds-body — 글자 내림 11-27).
// `color-scheme`: 브라우저 기본 날짜 · 시간 칸의 달력 아이콘이 어두운 화면에서도 보이게 한다(앱 테마는 `.dark` 클래스라 브라우저에 따로 알려야 한다).
const FIELD =
  '[color-scheme:light] dark:[color-scheme:dark] w-full min-w-0 rounded-ds-control border border-ds-line-control bg-ds-surface px-4 text-base text-ds-ink outline-none transition-colors duration-(--ds-duration-fast) motion-reduce:transition-none lg:text-ds-body ' +
  `placeholder:text-ds-ink-3 ${FIELD_FOCUS} ` +
  `disabled:pointer-events-none disabled:cursor-not-allowed ${DISABLED_INPUT_FACE} ` +
  'aria-invalid:border-ds-failed';

// Base UI의 className은 «상태를 받는 함수»도 허용하지만 cn()은 함수를 조용히 버린다 — 이 부품은 문자열만 받는다(현행 ui/checkbox와 같은 약속).
// `size`: 입력칸의 네이티브 `size`(글자 수)는 이 부품에서 쓰지 않는다(호출처 0) — Button처럼 크기 이름 md · sm을 받는다(story 5186).
export type InputProps = Omit<ComponentProps<typeof InputPrimitive>, 'className' | 'size'> & { className?: string; size?: 'md' | 'sm' };

/**
 * UI-3(a9d56577) Input — doc §4 #3. 높이 40(폰 = coarse 포인터는 44 — 누름 영역 · story 5048 T0 ①: 조작 높이 40 하나) · `surface`(흰 칸) 바탕 · `line-control` 경계(3:1 — 키트 «흰 칸 + 선», 회색 채움은 걷음 · story 5048 T0 ②a) · 초점 = `action` 경계 + 링 · 오류(`aria-invalid`) = `failed` 경계.
 * 오류는 색만으로 말하지 않는다 — 보이는 글과 아이콘은 `Field`가 칸 아래에 붙인다(Input 혼자 쓰면 호출부가 오류 글을 준다).
 * story 5186: `size="sm"` = 촘촘한 줄 전용(데스크톱 앱의 찾기 줄) 높이 24 · 좌우 12 · 글 13 — 기본이 아니다(호출부가 고른다): 조작 높이 40 하나는 md가 그대로 지킨다. 폰의 글 16(iOS 확대 방지)은 sm도 그대로.
 */
export function Input({ className, size = 'md', ...props }: InputProps) {
  return <InputPrimitive data-slot="ds-input" className={cn(FIELD, size === 'sm' ? 'h-ds-control-xs px-3 lg:text-ds-small' : 'h-ds-control touch:h-ds-touch', className)} {...props} />;
}

export type TextareaProps = ComponentProps<'textarea'>;

/** UI-3(a9d56577) Textarea — Input과 같은 토큰 · 같은 글자 규칙, 최소 높이 64 · 세로로만 늘림. */
export function Textarea({ className, ...props }: TextareaProps) {
  return <textarea data-slot="ds-textarea" className={cn(FIELD, 'min-h-16 resize-y py-2', className)} {...props} />;
}
