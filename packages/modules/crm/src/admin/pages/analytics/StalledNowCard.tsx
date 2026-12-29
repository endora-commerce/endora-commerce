import { useMemo, useState, type ReactNode } from 'react';
import type { OpportunityStalledNow, OpportunityWorkflowStatus, StallGroupBy } from '@endora-commerce/contracts';
import { EChart, type EChartProps, FigureCard, prefersReducedMotion, useChartColors, useFigure } from '@endora-commerce/admin-kit/components';
import { TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmAnalyticsApi, type AnalyticsAnswer, type StalledNowFilters } from '../../analytics-api.js';
import { useReportedTimeZone } from '../../lib/reporting-time-zone.js';
import {
  NoProbabilityNote,
  RowHeader,
  SetThresholdsLink,
  StallGroupBySelect,
  StallTable,
  StallValues,
  anyValue,
  anyWeighted,
  noThresholdIn,
  segmentStyle,
  tintStyle,
  useCountLabel,
  useStallGroupName,
} from './stall-parts.js';

export interface StalledNowCardProps {
  /** The Sales Channel and the representative — never the range, so always a valid ask. */
  filters: StalledNowFilters;
  /** The workflow's statuses, for their names; `null` when they could not be read. */
  statuses: readonly OpportunityWorkflowStatus[] | null;
}

type Figures = OpportunityStalledNow['totals'];

/** One group's line of the table — or the totals'. */
function FiguresRow({ label, figures, className }: { label: string; figures: Figures; className?: string }): ReactNode {
  const count = useCountLabel();
  return (
    <TableRow className={className}>
      <RowHeader>{label}</RowHeader>
      <TableCell className="text-right tabular-nums">{count(figures.stalled.count)}</TableCell>
      <TableCell className="text-right tabular-nums">
        <StallValues values={figures.stalled.values} />
      </TableCell>
      <TableCell className="text-right tabular-nums">{count(figures.overdue.count)}</TableCell>
      <TableCell className="text-right tabular-nums">
        <StallValues values={figures.overdue.values} />
      </TableCell>
      <TableCell className="text-right tabular-nums">{count(figures.both.count)}</TableCell>
    </TableRow>
  );
}

/**
 * *Stalled now* (`specs/224-crm-stalled-opportunities/` FR-050): the open Opportunities that are
 * stalled, overdue, or both at this moment, per group — whatever the range, which is why it
 * asks for none. The chart draws the two counts; the table carries them and the money, one line
 * per currency, full and — where a status has a win probability — weighted.
 */
export function StalledNowCard({ filters, statuses }: StalledNowCardProps): ReactNode {
  const t = useTranslation('crm');
  const colors = useChartColors();
  const [groupBy, setGroupBy] = useState<StallGroupBy>('status');
  const nameOf = useStallGroupName(statuses);
  const title = t('analytics.stall.now.title');
  const noThreshold = noThresholdIn(statuses);
  const { salesChannelId, assignedAdminUserId } = filters;

  const load = useMemo(
    () => (): Promise<AnalyticsAnswer<OpportunityStalledNow>> =>
      crmAnalyticsApi.stalledNow({ salesChannelId, assignedAdminUserId }, groupBy),
    [salesChannelId, assignedAdminUserId, groupBy],
  );
  const figure = useFigure(useReportedTimeZone(load));

  const chart = (data: OpportunityStalledNow): EChartProps['option'] => ({
    animation: !prefersReducedMotion(),
    grid: { left: 8, right: 32, top: 32, bottom: 28, containLabel: true },
    legend: { top: 0, textStyle: { color: colors.text } },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    xAxis: {
      type: 'value',
      minInterval: 1,
      name: t('analytics.stall.chart.count'),
      nameLocation: 'middle',
      nameGap: 24,
      nameTextStyle: { color: colors.muted },
      axisLabel: { color: colors.muted },
      splitLine: { lineStyle: { color: colors.line } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: data.rows.map((row) => nameOf(row.key)),
      axisLabel: { color: colors.text },
      axisLine: { lineStyle: { color: colors.line } },
      axisTick: { show: false },
    },
    series: [
      {
        name: t('analytics.stall.now.col.stalled'),
        type: 'bar',
        barMaxWidth: 20,
        itemStyle: segmentStyle(colors, colors.bar),
        data: data.rows.map((row) => row.stalled.count),
      },
      {
        name: t('analytics.stall.now.col.overdue'),
        type: 'bar',
        barMaxWidth: 20,
        itemStyle: tintStyle(colors),
        data: data.rows.map((row) => row.overdue.count),
      },
    ],
  });

  return (
    <FigureCard
      errorFallback={t('analytics.error.load')}
      title={title}
      headingLevel={3}
      description={t('analytics.stall.now.description')}
      figure={figure}
      isEmpty={(data): boolean => data.totals.stalled.count === 0 && data.totals.overdue.count === 0}
      // While no status has a threshold, "nothing is stalled" would be true and misleading:
      // say why nothing can stall, and lead whoever may set a threshold there (as the list does).
      emptyMessage={noThreshold ? t('opportunity.stalled.empty.noThresholdTitle') : t('analytics.stall.now.empty')}
      emptyAction={
        noThreshold ? (
          <>
            <p>{t('opportunity.stalled.empty.noThresholdBody')}</p>
            <SetThresholdsLink />
          </>
        ) : undefined
      }
      className="lg:col-span-2"
      action={<StallGroupBySelect value={groupBy} onChange={setGroupBy} figureTitle={title} />}
    >
      {(data): ReactNode => {
        const money = [data.totals.stalled.values, data.totals.overdue.values];
        return (
          <>
            <div aria-hidden="true" className="min-w-0 overflow-hidden">
              <EChart option={chart(data)} className="w-full" style={{ height: Math.max(160, data.rows.length * 52 + 72) }} />
            </div>
            <StallTable title={title}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t(`analytics.stall.groupBy.${data.groupBy}`)}</TableHead>
                  <TableHead scope="col" className="text-right">{t('analytics.stall.now.col.stalled')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('analytics.stall.now.col.stalledValue')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('analytics.stall.now.col.overdue')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('analytics.stall.now.col.overdueValue')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('analytics.stall.now.col.both')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((row) => (
                  <FiguresRow key={row.key.id ?? ''} label={nameOf(row.key)} figures={row} />
                ))}
              </TableBody>
              <TableFooter>
                <FiguresRow label={t('analytics.stall.col.total')} figures={data.totals} className="font-medium" />
              </TableFooter>
            </StallTable>
            {data.truncated ? <p className="text-xs text-muted-foreground">{t('analytics.stall.truncated')}</p> : null}
            <NoProbabilityNote show={anyValue(money) && !anyWeighted(money)} />
          </>
        );
      }}
    </FigureCard>
  );
}
