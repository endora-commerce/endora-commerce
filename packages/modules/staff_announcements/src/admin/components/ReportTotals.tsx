import type { ReactNode } from 'react';
import type { StaffAnnouncementReportTotals } from '@endora-commerce/contracts';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Badge } from '@endora-commerce/admin-kit/ui';
import { formatCount } from '../lib/format.js';

/**
 * The report's totals as stat tiles (`contracts/admin-ui.md` §3.4; US3 AS-4,
 * FR-014): Recipients, Read, Acknowledged — only when the announcement asks for
 * it — Outstanding and No longer active. The server's numbers are shown as
 * served: they cover every recipient whatever the list is filtered to, and
 * done + outstanding + no longer active = recipients by construction.
 *
 * A `<dl>`, so each number is read with its name; the tile chrome is one
 * region per total (Common Region), the number its largest text. Two compact
 * columns on a phone, so the list below starts on the first screen (review
 * B2). An outstanding count above zero is drawn with the kit's `warning`
 * badge — the token StatusBadge's variants come from — never a raw palette
 * colour.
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
      {/* A wrapping row, not a grid: the kit theme turns every grid in the page into one column
          below 1024px, which stacked five full-width tiles over the list (review B2). */}
      <dl className="flex flex-wrap gap-2 sm:gap-3">
        {tiles.map((tile) => (
          <div
            key={tile.key}
            className="min-w-0 basis-[calc((100%-0.5rem)/2)] rounded-lg border bg-card px-3 py-2 sm:basis-[calc((100%-1.5rem)/3)] sm:p-4 lg:flex-1 lg:basis-0"
          >
            <dt className="text-xs text-muted-foreground sm:text-sm">{t(`report.totals.${tile.key}`)}</dt>
            <dd className="mt-0.5 text-xl font-semibold tabular-nums sm:mt-1 sm:text-2xl">
              {tile.emphasis ? (
                <Badge variant="warning" className="px-1.5 py-0 text-xl font-semibold sm:text-2xl">
                  {formatCount(tile.value, language)}
                </Badge>
              ) : (
                formatCount(tile.value, language)
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
