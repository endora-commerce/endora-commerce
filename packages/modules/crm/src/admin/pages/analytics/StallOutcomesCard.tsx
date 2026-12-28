import { useMemo, useState, type ReactNode } from 'react';
import type {
  OpportunityStallBucket,
  OpportunityStallOutcomes,
  OpportunityWorkflowStatus,
  StallGroupBy,
} from '@endora-commerce/contracts';
import { EChart, type EChartProps, FigureCard, prefersReducedMotion, useChartColors, useFigure } from '@endora-commerce/admin-kit/components';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmAnalyticsApi, type AnalyticsAnswer, type AnalyticsFilters } from '../../analytics-api.js';
import { useReportedTimeZone } from '../../lib/reporting-time-zone.js';
import {
  NoProbabilityNote,
  StallGroupBySelect,
  StallValues,
  anyValue,
  anyWeighted,
  useStallGroupName,
} from './stall-parts.js';

const OUTCOMES = ['won', 'lost', 'closed', 'movedOn', 'stillStalled'] as const;
type Outcome = (typeof OUTCOMES)[number];

/**
 * Each outcome's colour on the chart — the chart is hidden from assistive technology and has a
 * legend; the table, which names every outcome in its header, is what carries the figure.
 */
const OUTCOME_COLOR: Record<Outcome, string> = {
  won: '#10b981',
  lost: '#ef4444',
  closed: '#64748b',
  movedOn: '#3b82f6',
  stillStalled: '#f59e0b',
};

export interface StallOutcomesCardProps {
  filters: AnalyticsFilters | null;
  statuses: readonly OpportunityWorkflowStatus[] | null;
  /** The earliest stall the reader may see, as *Stalls over time* answered it; `null` for none yet. */
  firstRecordedAt: string | null | undefined;
}

/** One outcome's count over its money, in one cell. */
function OutcomeCell({ bucket }: { bucket: OpportunityStallBucket }): ReactNode {
  return (
    <>
      <div>{bucket.count}</div>
      {bucket.count > 0 ? (
        <div className="text-muted-foreground">
          <StallValues values={bucket.values} />
        </div>
      ) : null}
    </>
  );
}

/** One group's line of the table — or the totals'. */
function OutcomesRow({
  label,
  figures,
  className,
}: {
  label: string;
  figures: OpportunityStallOutcomes['totals'];
  className?: string;
}): ReactNode {
  return (
    <TableRow className={className}>
      <TableCell>{label}</TableCell>
      {OUTCOMES.map((outcome) => (
        <TableCell key={outcome} className="text-right tabular-nums">
          <OutcomeCell bucket={figures[outcome]} />
        </TableCell>
      ))}
    </TableRow>
  );
}

/**
 * *After stalling* (`specs/224-crm-stalled-opportunities/` FR-052): of the Opportunities that
 * stalled in the range, each counted once by its first stall in it, what became of them — won,
 * lost, closed, moved on or still stalled — at their value when they stalled. The status and the
 * representative are those of the moment it stalled.
 */
export function StallOutcomesCard({ filters, statuses, firstRecordedAt }: StallOutcomesCardProps): ReactNode {
  const t = useTranslation('crm');
  const colors = useChartColors();
  const [groupBy, setGroupBy] = useState<StallGroupBy>('status');
  const nameOf = useStallGroupName(statuses);
  const load = useMemo(
    () =>
      filters
        ? (): Promise<AnalyticsAnswer<OpportunityStallOutcomes>> => crmAnalyticsApi.stallOutcomes(filters, groupBy)
        : null,
    [filters, groupBy],
  );
  const figure = useFigure(useReportedTimeZone(load));

  const chart = (data: OpportunityStallOutcomes): EChartProps['option'] => ({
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
    series: OUTCOMES.map((outcome) => ({
      name: t(`analytics.stall.outcome.${outcome}`),
      type: 'bar' as const,
      stack: 'outcomes',
      barMaxWidth: 28,
      itemStyle: { color: OUTCOME_COLOR[outcome] },
      data: data.rows.map((row) => row[outcome].count),
    })),
  });

  const isEmpty = (data: OpportunityStallOutcomes): boolean => OUTCOMES.every((outcome) => data.totals[outcome].count === 0);

  return (
    <FigureCard
      errorFallback={t('analytics.error.load')}
      title={t('analytics.stall.outcomes.title')}
      description={t('analytics.stall.outcomes.description')}
      figure={figure}
      isEmpty={isEmpty}
      emptyMessage={firstRecordedAt === null ? t('analytics.stall.empty.nothingYet') : t('analytics.stall.outcomes.empty')}
      action={<StallGroupBySelect value={groupBy} onChange={setGroupBy} />}
    >
      {(data): ReactNode => {
        const money = OUTCOMES.map((outcome) => data.totals[outcome].values);
        return (
          <>
            <div aria-hidden="true" className="min-w-0 overflow-hidden">
              <EChart option={chart(data)} className="w-full" style={{ height: Math.max(160, data.rows.length * 44 + 72) }} />
            </div>
            <div className="overflow-x-auto">
              <Table aria-label={t('analytics.stall.outcomes.title')}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t(`analytics.stall.groupBy.${data.groupBy}`)}</TableHead>
                    {OUTCOMES.map((outcome) => (
                      <TableHead key={outcome} className="text-right">
                        {t(`analytics.stall.outcome.${outcome}`)}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.map((row) => (
                    <OutcomesRow key={row.key.id ?? ''} label={nameOf(row.key)} figures={row} />
                  ))}
                  <OutcomesRow label={t('analytics.stall.col.total')} figures={data.totals} className="font-medium" />
                </TableBody>
              </Table>
            </div>
            {data.truncated ? <p className="text-xs text-muted-foreground">{t('analytics.stall.truncated')}</p> : null}
            <NoProbabilityNote show={anyValue(money) && !anyWeighted(money)} />
          </>
        );
      }}
    </FigureCard>
  );
}
