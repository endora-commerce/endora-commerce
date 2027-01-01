import type { ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * A recorded count, or "—" when it is withheld from the caller (spec 202 FR-109, D31).
 *
 * A withheld count is `null` from the server, and must never read as `0`: the dash carries a
 * screen-reader label saying the count is withheld and, on pointer devices, a title with the reason.
 * The reason is not hover-only where it matters: the run detail shows it as a visible note.
 */
export function CountValue({ value }: { value: number | null }): ReactNode {
  const t = useTranslation('product_feeds');
  if (value !== null) return String(value);
  return (
    <span title={t('runs.counts.withheldNote')}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{t('runs.counts.withheld')}</span>
    </span>
  );
}
