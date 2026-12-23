'use client';

import { useEffect, type ReactNode } from 'react';

/**
 * Moves focus to `targetId` once, when it mounts and the address's fragment names it. For a visitor
 * sent here through sign-in (`specs/215-product-reviews/` contracts/communication-consents.md §9.6): a
 * client navigation scrolls to a fragment without focusing it.
 */
export function FocusOnFragment({ targetId }: { targetId: string }): ReactNode {
  useEffect(() => {
    if (window.location.hash === `#${targetId}`) document.getElementById(targetId)?.focus();
  }, [targetId]);
  return null;
}
