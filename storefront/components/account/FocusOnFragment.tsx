'use client';

import { useEffect, type ReactNode } from 'react';
import { arrivedAt } from '../../lib/arrived-at';

/**
 * Moves focus to `targetId` once, when it mounts and the address names it. For a visitor
 * sent here through sign-in (`specs/215-product-reviews/` contracts/communication-consents.md §9.6): a
 * client navigation can scroll to a heading without focusing it.
 */
export function FocusOnFragment({ targetId }: { targetId: string }): ReactNode {
  useEffect(() => {
    if (arrivedAt(targetId)) document.getElementById(targetId)?.focus();
  }, [targetId]);
  return null;
}
