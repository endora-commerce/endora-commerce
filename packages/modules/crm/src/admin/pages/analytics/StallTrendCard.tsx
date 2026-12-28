import { useEffect, useMemo, type ReactNode } from 'react';
import type { OpportunityStallTrend } from '@endora-commerce/contracts';
import { EChart, type EChartProps, FigureCard, prefersReducedMotion, useChartColors, useFigure } from '@endora-commerce/admin-kit/components';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmAnalyticsApi, type AnalyticsAnswer, type AnalyticsFilters } from '../../analytics-api.js';
import { monthLabel, periodsOf } from '../../lib/analytics-format.js';
import { calendarDateLabel } from '../../lib/labels.js';
import { useReportedTimeZone } from '../../lib/reporting-time-zone.js';
import { NoProbabilityNote, StallValues, addStallValues, anyValue, anyWeighted } from './stall-parts.js';

export interface StallTrendCardProps {
  filters: AnalyticsFilters | null;
  /**
   * Told the earliest stall the reader may see once the figure has arrived — `null` when nothing
   * has been recorded yet — so the section can say from when stalls exist (FR-057).
   */
  onFirstRecorded?: (firstRecordedAt: string | null) => void;
}

/**
 * *Stalls over time* (`specs/224-crm-stalled-opportunities/` FR-051): the stalls recorded in the
 * range, per day or month of the reporting time zone, those that crossed their threshold apart
 * from those recorded silently. The chart has every period of the range on its axis; the table
 * lists the periods that hold a stall, with the value recorded with them.
 */
export function StallTrendCard({ filters, onFirstRecorded }: StallTrendCardProps): ReactNode {
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  const colors = useChartColors();
  const load = useMemo(
    () => (filters ? (): Promise<AnalyticsAnswer<OpportunityStallTrend>> => crmAnalyticsApi.stallTrend(filters) : null),
    [filters],
  );
  const figure = useFigure(useReportedTimeZone(load));
  const firstRecordedAt = figure.data ? figure.data.firstRecordedAt : undefined;

  useEffect(() => {
    if (firstRecordedAt !== undefined) onFirstRecorded?.(firstRecordedAt);
  }, [firstRecordedAt, onFirstRecorded]);

  const periodLabel = (period: string, bucket: OpportunityStallTrend['bucket']): string =>
    bucket === 'day' ? calendarDateLabel(period, language) : monthLabel(period, language);

  const chart = (data: OpportunityStallTrend): EChartProps['option'] => {
    const periods = filters ? periodsOf(filters.from, filters.to, data.bucket) : data.rows.map((row) => row.period);
    const byPeriod = new Map(data.rows.map((row) => [row.period, row]));
    return {
      animation: !prefersReducedMotion(),
      grid: { left: 8, right: 16, top: 32, bottom: 8, containLabel: true },
      legend: { top: 0, textStyle: { color: colors.text } },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      xAxis: {
        type: 'category',
        data: periods.map((period) => periodLabel(period, data.bucket)),
        axisLabel: { color: colors.muted },
        axisLine: { lineStyle: { color: colors.line } },
        axisTick: { show: false },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        axisLabel: { color: colors.muted },
        splitLine: { lineStyle: { color: colors.line } },
      },
      series: [
        {
          name: t('analytics.stall.crossed'),
          type: 'bar',
          stack: 'stalls',
          barMaxWidth: 28,
          itemStyle: { color: colors.bar },
          data: periods.map((period) => byPeriod.get(period)?.crossed.count ?? 0),
        },
        {
          name: t('analytics.stall.silent'),
          type: 'bar',
          stack: 'stalls',
          barMaxWidth: 28,
          itemStyle: { color: colors.muted },
          data: periods.map((period) => byPeriod.get(period)?.silent.count ?? 0),
        },
      ],
    };
  };

  return (
    <FigureCard
      errorFallback={t('analytics.error.load')}
      title={t('analytics.stall.trend.title')}
      description={t('analytics.stall.trend.description')}
      figure={figure}
      isEmpty={(data): boolean => data.rows.length === 0}
      emptyMessage={
        figure.data && figure.data.firstRecordedAt === null
          ? t('analytics.stall.empty.nothingYet')
          : t('analytics.stall.trend.empty')
      }
    >
      {(data): ReactNode => {
        const money = data.rows.flatMap((row) => [row.crossed.values, row.silent.values]);
        return (
          <>
            <div aria-hidden="true" className="min-w-0 overflow-hidden">
              <EChart option={chart(data)} className="w-full" style={{ height: 220 }} />
            </div>
            <div className="overflow-x-auto">
              <Table aria-label={t('analytics.stall.trend.title')}>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('analytics.stall.trend.col.period')}</TableHead>
                    <TableHead className="text-right">{t('analytics.stall.crossed')}</TableHead>
                    <TableHead className="text-right">{t('analytics.stall.silent')}</TableHead>
                    <TableHead className="text-right">{t('analytics.stall.trend.col.value')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.map((row) => (
                    <TableRow key={row.period}>
                      <TableCell className="whitespace-nowrap">{periodLabel(row.period, data.bucket)}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.crossed.count}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.silent.count}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        <StallValues values={addStallValues(row.crossed.values, row.silent.values)} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <p className="text-xs text-muted-foreground">{t('analytics.stall.trend.note')}</p>
            <NoProbabilityNote show={anyValue(money) && !anyWeighted(money)} />
          </>
        );
      }}
    </FigureCard>
  );
}
