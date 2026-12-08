'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer, NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { ExternalLink, Link2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { safeHttpUrl } from '../lib/safe-content-url';
import { cardVariants } from '@/components/ui/card';
import { isImeComposing } from '@/lib/ime-composition';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

// ─── URL Helpers ──────────────────────────────────────────────────────────────

type EmbedService = 'youtube' | 'figma' | 'fallback';

interface EmbedInfo {
  type: EmbedService;
  embedUrl: string;
}

// story #2809(페드루군 AC 지적) — hostname.includes('youtube.com')류 부분일치는 hostname이
// 정확히 그 도메인이거나 그 서브도메인일 때만 참이어야 한다(느슨한 substring 매치는
// "notyoutube.com" 같은 오탐도 통과시킨다 — CSP가 뒷단에서 막아 보안 구멍은 아니지만
// 판정 자체가 틀리다).
function isDomainOrSubdomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

export function detectEmbedService(url: string): EmbedInfo {
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol)) return { type: 'fallback', embedUrl: url };

    // YouTube — CSP frame-src가 정확히 `https://www.youtube.com`만 허용하므로(story #2809),
    // 입력이 어떤 형태든(youtube.com·music.youtube.com·이미 /embed/ 경로 등) 항상 그
    // canonical origin으로 재작성해야 한다 — 원본 URL을 그대로 통과시키면(구 코드, 페드루군
    // AC 지적) www 없는 호스트나 서브도메인 /embed/ URL이 CSP에 막혀 조용히 백지가 된다.
    const isYoutubeHost = isDomainOrSubdomain(parsed.hostname, 'youtube.com');
    const ytVideoId = isYoutubeHost
      ? (parsed.searchParams.get('v') ?? (parsed.pathname.startsWith('/embed/') ? parsed.pathname.slice('/embed/'.length) : null))
      : parsed.hostname === 'youtu.be'
        ? parsed.pathname.slice(1)
        : null;
    if (ytVideoId) {
      return { type: 'youtube', embedUrl: `https://www.youtube.com/embed/${ytVideoId}` };
    }

    // Figma
    if (
      isDomainOrSubdomain(parsed.hostname, 'figma.com') &&
      /^\/(file|design|proto)\//.test(parsed.pathname)
    ) {
      return {
        type: 'figma',
        embedUrl: `https://www.figma.com/embed?embed_host=share&url=${encodeURIComponent(url)}`,
      };
    }
  } catch { /* invalid URL */ }

  return { type: 'fallback', embedUrl: url };
}

// ─── Embed View ───────────────────────────────────────────────────────────────

export function EmbedView({ node, updateAttributes, selected }: ReactNodeViewProps) {
  const t = useTranslations('docs');
  const url = (node.attrs.url as string) ?? '';
  const [editUrl, setEditUrl] = useState(url);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setEditUrl(url); }, [url]);

  const applyUrl = useCallback(() => {
    const trimmed = editUrl.trim();
    if (trimmed) updateAttributes({ url: trimmed });
  }, [editUrl, updateAttributes]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    // 한글 등 입력기 조합 중의 엔터(글자 확정) · 에스케이프(조합 취소)는 적용 · 되돌림으로 읽지 않는다 — 반쯤 쓴 URL이 그대로 적용되던 것(4831 측정 중 발견).
    if (isImeComposing(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); applyUrl(); }
    if (e.key === 'Escape') setEditUrl(url);
  }, [applyUrl, url]);

  const { type, embedUrl } = detectEmbedService(url);

  return (
    <NodeViewWrapper as="div" className="my-4 not-prose" contentEditable={false}>
      {/* URL editor — visible when block is selected */}
      {selected && (
        <div className="mb-2 flex items-center gap-2 rounded-xl border border-ds-line-control dark:bg-ds-surface-sunk px-3 py-2">
          <Link2 className="size-ds-icon-sm flex-shrink-0 text-muted-foreground" />
          <Input
            ref={inputRef}
            value={editUrl}
            onChange={(e) => setEditUrl(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={applyUrl}
            placeholder={t('embedUrlPlaceholder')}
            // brand 색 면(bg-ds-action-soft) 안이라 흐린 안내 글자를 받치는 불투명 면을 남긴다(부품은 투명 · dark:bg-ds-surface-sunk).
            className="min-w-0 flex-1 bg-card dark:bg-card"
          />
        </div>
      )}

      {/* Embed content */}
      {url ? (
        <>
          {type === 'youtube' && (
            <div className="aspect-video w-full overflow-hidden rounded-xl border border-border">
              <iframe
                src={embedUrl}
                title={t('embedYoutubeTitle')}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className="h-full w-full"
              />
            </div>
          )}
          {type === 'figma' && (
            <div className="h-120 w-full overflow-hidden rounded-xl border border-border">
              <iframe
                src={embedUrl}
                title={t('embedFigmaTitle')}
                allow="fullscreen"
                allowFullScreen
                className="h-full w-full"
              />
            </div>
          )}
          {type === 'fallback' && (
            // story #4324 — 렌더러와 같은 거름(`safeHttpUrl`): http/https만 링크로. 그 밖(javascript: 등)은 링크 없이 글자만(작성자가
            // 고칠 수 있게 주소는 보인다 — 편집기 자기 글). React 19가 javascript: href를 막아도 같은 싱크 부류라 한 원천으로 거른다.
            safeHttpUrl(url) ? (
              <a
                href={safeHttpUrl(url) ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-3 rounded-xl border border-border dark:bg-ds-surface-sunk px-4 py-3 text-sm transition-colors hover:bg-ds-surface-sunk dark:hover:bg-ds-surface-high"
              >
                <ExternalLink className="size-ds-icon-sm flex-shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-ds-ink-2">{url}</span>
              </a>
            ) : (
              <div className={cn(cardVariants({ surface: 'subtle', radius: 'compact' }), 'flex items-center gap-3 px-4 py-3 text-sm opacity-70')}>
                <Link2 className="size-ds-icon-sm flex-shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{t('embedLinkBlocked')}</span>
              </div>
            )
          )}
        </>
      ) : (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-border px-4 py-4 text-sm text-muted-foreground">
          <Link2 className="size-ds-icon-sm" />
          <span>{t('embedUrlSelectHint')}</span>
        </div>
      )}
    </NodeViewWrapper>
  );
}

// ─── Node Definition ──────────────────────────────────────────────────────────

export const EmbedBlock = Node.create({
  name: 'embedBlock',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      // story #4339 — 저장 형식은 `data-url`(아래 renderHTML · 렌더러 RENDERER_CONTENT_ATTRIBUTES)인데 여기 parseHTML이 없어 Tiptap 기본값이
      // `url` 속성만 읽었다 → HTML 문서를 편집기로 열면 링크 카드가 빈 블록 · 그대로 저장하면 URL이 사라짐. `url`은 옛 모양 대비.
      url: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-url') ?? el.getAttribute('url') ?? '',
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="embedBlock"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const { url, ...rest } = HTMLAttributes as Record<string, unknown>;
    return ['div', mergeAttributes({ 'data-type': 'embedBlock', 'data-url': url }, rest)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmbedView);
  },
});
