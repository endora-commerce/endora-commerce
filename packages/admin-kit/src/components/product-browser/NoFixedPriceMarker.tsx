import type { ReactNode } from 'react';
import { Tag } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Badge } from '../../ui/badge.js';

export interface NoFixedPriceMarkerProps {
  className?: string | undefined;
}

/**
 * `specs/202-product-visibility-rules/` (FR-043) — the "no fixed price" marker: a product a
 * restricted administrator sees only because a "≥ 0" condition of their visibility category is
 * met at price 0. One component for every place it is shown — the product picker, the product
 * browser and a quote line — so it reads and looks the same everywhere (Law of Similarity).
 *
 * The text is fixed and is the owner's (en "no fixed price", pl "brak ustalonej ceny"), from the
 * kit's `core` bundle. It is a neutral **outline** badge: the meaning is carried by the words, not
 * by a colour (WCAG 1.4.1), and the border is a real one, so it stays drawn under forced colours.
 * It is deliberately not amber or red — amber already means Archived on these screens and red an
 * error, and the marker is neither: it never blocks anything. Its border is darker than the plain
 * outline badge's and it leads with a small tag icon (decorative, `aria-hidden`), so it is not
 * mistaken for the *Inactive* outline badge beside it. It wraps rather than overflows, so the
 * Polish text fits a 360 px line.
 */
export function NoFixedPriceMarker({ className }: NoFixedPriceMarkerProps): ReactNode {
  const t = useTranslation('core');
  return (
    <Badge
      variant="outline"
      data-no-fixed-price=""
      className={cn('gap-1 whitespace-normal border-muted-foreground/50', className)}
    >
      <Tag className="size-3 shrink-0" aria-hidden="true" />
      <span>{t('productBrowser.marker.noFixedPrice')}</span>
    </Badge>
  );
}
