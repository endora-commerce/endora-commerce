import { useEffect, useMemo, type ReactNode } from 'react';
import type { OpportunityStallTrend, OpportunityWorkflowStatus } from '@endora-commerce/contracts';
import { EChart, type EChartProps, FigureCard, prefersReducedMotion, useChartColors, useFigure } from '@endora-commerce/admin-kit/components';
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmAnalyticsApi, type AnalyticsAnswer, type AnalyticsFilters } from '../../analytics-api.js';
import { calendarDateIn, monthLabel, periodsOf, shortDayLabel, shortMonthLabel } from '../../lib/analytics-format.js';
import { calendarDateLabel } from '../../lib/labels.js';
import { useReportedTimeZone } from '../../lib/reporting-time-zone.js';
import {
  NoProbabilityNote,
  RowHeader,
  SetThresholdsLink,
  StallTable,
  StallValues,
  addStallValues,
  anyValue,
  anyWeighted,
  noThresholdIn,
  segmentStyle,
  tintStyle,
  useCountLabel,
} from './stall-parts.js';

export interface StallTrendCardProps {
  filters: AnalyticsFilters | null;
  /** The workflow's statuses — whether any has a threshold; `null` when they could not be read. */
  statuses: readonly OpportunityWorkflowStatus[] | null;
  /** The reporting time zone the server counted in, for the day stalls began to be recorded. */
  timeZone: string | null;
  /**
   * Told the earliest stall the reader may see once the figure has arrived — `null` when nothing
   * has been recorded yet — so the section can say from when stalls exist (FR-057).
   */
  onFirstRecorded?: (firstRecordedAt: string | null) => void;
}

/**
 * *Stalls over time* (`specs/224-crm-stalled-opportunities/` FR-051): the stalls recorded in the
 * range, per day or month of the reporting time zone, those that crossed their threshold apart
 * from those recorded silently. The chart has every period of the range on its axis, the ones
 * before stalls were recorded shaded so they do not read as none; the table lists the periods
 * that hold a stall, with the value recorded with them.
 */
export function StallTrendCard({ filters, statuses, timeZone, onFirstRecorded }: StallTrendCardProps): ReactNode {
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  const colors = useChartColors();
  const count = useCountLabel();
  const title = t('analytics.stall.trend.title');
  const noThreshold = noThresholdIn(statuses);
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
  const axisLabel = (period: string, bucket: OpportunityStallTrend['bucket']): string =>
    bucket === 'day' ? shortDayLabel(period, language) : shortMonthLabel(period, language);

  const chart = (data: OpportunityStallTrend): EChartProps['option'] => {
    const periods = filters ? periodsOf(filters.from, filters.to, data.bucket) : data.rows.map((row) => row.period);
    const byPeriod = new Map(data.rows.map((row) => [row.period, row]));
    // The periods before the first recorded stall: nothing was recorded then, which is not none.
    const firstDay = data.firstRecordedAt ? calendarDateIn(data.firstRecordedAt, timeZone) : null;
    const firstPeriod = firstDay === null ? null : data.bucket === 'day' ? firstDay : firstDay.slice(0, 7);
    const unrecorded = firstPeriod === null ? [] : periods.filter((period) => period < firstPeriod);
    const shade: Record<string, unknown> =
      unrecorded.length > 0
        ? {
            markArea: {
              silent: true,
              itemStyle: { color: colors.line },
              label: { color: colors.muted, position: 'insideTop' as const },
              data: [
                [
                  { name: t('analytics.stall.trend.notRecorded'), xAxis: axisLabel(unrecorded[0] ?? '', data.bucket) },
                  { xAxis: axisLabel(unrecorded[unrecorded.length - 1] ?? '', data.bucket) },
                ],
              ],
            },
          }
        : {};
    return {
      animation: !prefersReducedMotion(),
      grid: { left: 8, right: 16, top: 32, bottom: 8, containLabel: true },
      legend: { top: 0, textStyle: { color: colors.text } },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      xAxis: {
        type: 'category',
        data: periods.map((period) => axisLabel(period, data.bucket)),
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
          itemStyle: segmentStyle(colors, colors.bar),
          data: periods.map((period) => byPeriod.get(period)?.crossed.count ?? 0),
          ...shade,
        },
        {
          name: t('analytics.stall.silent'),
          type: 'bar',
          stack: 'stalls',
          barMaxWidth: 28,
          itemStyle: tintStyle(colors),
          data: periods.map((period) => byPeriod.get(period)?.silent.count ?? 0),
        },
      ],
    };
  };

  const nothingYet = figure.data !== null && figure.data.firstRecordedAt === null;

  return (
    <FigureCard
      errorFallback={t('analytics.error.load')}
      title={title}
      headingLevel={3}
      description={t('analytics.stall.trend.description')}
      figure={figure}
      isEmpty={(data): boolean => data.rows.length === 0}
      emptyMessage={nothingYet ? t('analytics.stall.empty.nothingYet') : t('analytics.stall.trend.empty')}
      emptyAction={nothingYet && noThreshold ? <SetThresholdsLink /> : undefined}
      className="lg:col-span-2"
    >
      {(data): ReactNode => {
        const money = data.rows.flatMap((row) => [row.crossed.values, row.silent.values]);
        return (
          <>
            <div aria-hidden="true" className="min-w-0 overflow-hidden">
              <EChart option={chart(data)} className="w-full" style={{ height: 220 }} />
            </div>
            <StallTable title={title}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t('analytics.stall.trend.col.period')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('analytics.stall.crossed')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('analytics.stall.silent')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('analytics.stall.trend.col.value')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((row) => (
                  <TableRow key={row.period}>
                    <RowHeader className="whitespace-nowrap">{periodLabel(row.period, data.bucket)}</RowHeader>
                    <TableCell className="text-right tabular-nums">{count(row.crossed.count)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(row.silent.count)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      <StallValues values={addStallValues(row.crossed.values, row.silent.values)} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </StallTable>
            <p className="text-xs text-muted-foreground">{t('analytics.stall.trend.note')}</p>
            <NoProbabilityNote show={anyValue(money) && !anyWeighted(money)} />
          </>
        );
      }}
    </FigureCard>
  );
}
