'use client';

import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/toast';
import { copyImageToClipboard, ImageActionError, saveImageAsFile, type ImageScope } from '@/lib/chat-image-actions';

/**
 * story 5073 — «copy image» · «save image» of a chat picture, with the person told in easy words what happened (the screen never fails silently: a copy that cannot be made says why and
 * points at the download). The bytes come from the picture's ORIGINAL — `lib/chat-image-actions.ts`.
 */
export function useImageActions(scope: ImageScope) {
  const t = useTranslations('chats');
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const { conversationId, storyId } = scope;

  const failure = useCallback((e: unknown): string => {
    const kind = e instanceof ImageActionError ? e.kind : 'fetch';
    if (kind === 'decode') return t('imageDecodeFailed');
    if (kind === 'clipboard') return t('imageClipboardFailed');
    return t('imageFetchFailed');
  }, [t]);

  const copy = useCallback(async (storedUrl: string, knownSignedUrl?: string | null) => {
    setBusy(true);
    try {
      await copyImageToClipboard(storedUrl, { conversationId, storyId }, knownSignedUrl);
      addToast({ type: 'success', title: t('imageCopied') });
    } catch (e) {
      addToast({ type: 'error', title: failure(e) });
    } finally {
      setBusy(false);
    }
  }, [conversationId, storyId, addToast, t, failure]);

  const save = useCallback(async (storedUrl: string, name: string | undefined, knownSignedUrl?: string | null) => {
    setBusy(true);
    try {
      await saveImageAsFile(storedUrl, { conversationId, storyId }, name, knownSignedUrl);
      addToast({ type: 'success', title: t('imageSaved') });
    } catch (e) {
      addToast({ type: 'error', title: failure(e) });
    } finally {
      setBusy(false);
    }
  }, [conversationId, storyId, addToast, t, failure]);

  return { copy, save, busy };
}
