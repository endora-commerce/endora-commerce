import type { ReactNode } from 'react';
import { textWeightField } from './typography.js';

/**
 * The read-more link's options a card listing offers — `blog.LatestPosts`
 * (T189) and, since feature 198, the product listings' showcase card. One
 * definition, so both blocks offer the same labels and values (SC-005).
 */
export const CARD_READ_MORE_FIELDS = {
  readMoreIcon: {
    type: 'select' as const,
    label: 'Read-more icon',
    options: [
      { label: 'None', value: 'none' },
      { label: 'Arrow', value: 'arrow' },
      { label: 'Plus', value: 'plus' },
    ],
  },
  readMoreAlign: {
    type: 'radio' as const,
    label: 'Read-more alignment',
    options: [
      { label: 'Left', value: 'start' },
      { label: 'Right', value: 'end' },
    ],
  },
  readMoreWeight: textWeightField('Read-more weight'),
};

/**
 * The icon after a card's read-more label — the post card's (T189) and, since
 * feature 198, the product showcase card's. Decorative: the link's accessible
 * name is its label.
 */
export type CardMoreIconName = 'arrow' | 'plus';

const MORE_ICON_PATHS: Record<CardMoreIconName, string> = {
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  plus: 'M12 5v14m-7-7h14',
};

/** The stored icon choice as an icon to draw, or `null` for none (or anything unknown). */
export function cardMoreIconOf(value: unknown): CardMoreIconName | null {
  return value === 'arrow' || value === 'plus' ? value : null;
}

export function CardMoreIcon({ icon, className }: { icon: CardMoreIconName; className: string }): ReactNode {
  return (
    <svg
      className={className}
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={MORE_ICON_PATHS[icon]} />
    </svg>
  );
}
