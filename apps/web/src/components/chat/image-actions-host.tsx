'use client';

import type { ReactNode } from 'react';
import { useImageActions } from './use-image-actions';
import type { ImageScope } from '@/lib/chat-image-actions';

export interface PressedImage {
  storedUrl: string;
  name: string;
}

/**
 * story 5073 — mounted ONLY while the menu of a picture is open (a right-click on a picture of a message): it holds the toast hook, so a message row that never meets a picture needs no toast
 * provider at all, and hands the two actions of THAT picture to the menu it draws.
 */
export function ImageActionsHost({ image, scope, children }: {
  image: PressedImage;
  scope: ImageScope;
  children: (actions: { onCopyImage: () => void; onSaveImage: () => void }) => ReactNode;
}) {
  const { copy, save } = useImageActions(scope);
  return <>{children({ onCopyImage: () => { void copy(image.storedUrl); }, onSaveImage: () => { void save(image.storedUrl, image.name); } })}</>;
}
