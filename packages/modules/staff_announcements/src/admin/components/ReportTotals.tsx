import type { ReactNode } from 'react';
import type { StaffAnnouncementReportTotals } from '@endora-commerce/contracts';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { formatCount } from '../lib/format.js';

/**
 * The report's totals as stat tiles (`contracts/admin-ui.md` §3.4; US3 AS-4,
 * FR-014): Recipients, Read, Acknowledged — only when the announcement asks for
 * it — Outstanding and No longer active. The server's numbers are shown as
 * served: they cover every recipient whatever the list is filtered to, and
 * done + outstanding + no longer active = recipients by construction.
 *
 * A `<dl>`, so each number is read with its name; the tile chrome is one
 * region per total (Common Region), the number its largest text.
 */
export function ReportTotals(props: { totals: StaffAnnouncementReportTotals; requiresAcknowledgement: boolean }): ReactNode {
  const t = useTranslation('staff_announcements');
  const { language } = useAppLanguage();
  const { totals } = props;
  const tiles: Array<{ key: string; value: number; emphasis?: boolean }> = [
    { key: 'recipients', value: totals.recipients },
    { key: 'read', value: totals.read },
    ...(props.requiresAcknowledgement && totals.acknowledged !== null ? [{ key: 'acknowledged', value: totals.acknowledged }] : []),
    { key: 'outstanding', value: totals.outstanding, emphasis: totals.outstanding > 0 },
    { key: 'noLongerActive', value: totals.noLongerActive },
  ];
  return (
    <section aria-label={t('report.totals.label')}>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map((tile) => (
          <div key={tile.key} className="rounded-lg border bg-card p-4">
            <dt className="text-sm text-muted-foreground">{t(`report.totals.${tile.key}`)}</dt>
            <dd className={`mt-1 text-2xl font-semibold tabular-nums ${tile.emphasis ? 'text-amber-700 dark:text-amber-400' : ''}`}>
              {formatCount(tile.value, language)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
