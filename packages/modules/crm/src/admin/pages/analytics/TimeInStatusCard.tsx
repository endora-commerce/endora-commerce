import { useMemo, useState, type ReactNode } from 'react';
import type { OpportunityTimeInStatusRow, OpportunityWorkflowStatus } from '@endora-commerce/contracts';
import { EChart, type EChartProps, FigureCard, prefersReducedMotion, useChartColors, useFigure } from '@endora-commerce/admin-kit/components';
import { statusBadgeStyle } from '@endora-commerce/admin-kit/lib';
import {
  Badge,
  MultiSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { crmAnalyticsApi, type AnalyticsAnswer, type AnalyticsFilters } from '../../analytics-api.js';
import { daysOf, durationLabel } from '../../lib/analytics-format.js';
import { NO_VALUE, workflowStatusLabel } from '../../lib/labels.js';
import { daysLabel } from '../../lib/stall-format.js';
import { useReportedTimeZone } from '../../lib/reporting-time-zone.js';

export interface TimeInStatusCardProps {
  filters: AnalyticsFilters | null;
  /** The workflow's statuses, for their names and colours; `null` when they could not be read. */
  statuses: readonly OpportunityWorkflowStatus[] | null;
}

const NEUTRAL = '#64748b';

/**
 * Average time in each selected status. The chart and the table say the same
 * thing; the table is what a screen reader is given, and it also carries what a
 * bar cannot — how many stays the average is over, and a status nobody entered.
 *
 * `specs/224-crm-stalled-opportunities/` FR-053 — extended rather than
 * duplicated: each status's alert threshold is marked on the chart, and the
 * table says it and how many of the stays were over it — against the threshold
 * the status has **today**, which the card says.
 */
export function TimeInStatusCard({ filters, statuses }: TimeInStatusCardProps): ReactNode {
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  const colors = useChartColors();
  const [selected, setSelected] = useState<string[]>([]);

  const load = useMemo(
    () =>
      filters
        ? (): Promise<AnalyticsAnswer<OpportunityTimeInStatusRow[]>> => crmAnalyticsApi.timeInStatus(filters, selected)
        : null,
    [filters, selected],
  );
  const figure = useFigure(useReportedTimeZone(load));

  const byCode = useMemo(
    () => new Map((statuses ?? []).map((status) => [status.code, status])),
    [statuses],
  );
  const nameOf = (code: string): string => {
    const status = byCode.get(code);
    return status ? workflowStatusLabel(status, language) : code;
  };
  const options = useMemo(
    () => (statuses ?? []).map((status) => ({ value: status.code, label: workflowStatusLabel(status, language) })),
    [statuses, language],
  );

  const chart = (rows: readonly OpportunityTimeInStatusRow[]): EChartProps['option'] => {
    const drawn = rows.filter((row) => row.sampleCount > 0 && row.averageSeconds !== null);
    // One line per threshold, named by the statuses that carry it.
    const thresholds = new Map<number, string[]>();
    for (const row of drawn) {
      if (row.thresholdDays === null || row.thresholdDays === undefined) continue;
      thresholds.set(row.thresholdDays, [...(thresholds.get(row.thresholdDays) ?? []), nameOf(row.statusCode)]);
    }
    return {
      animation: !prefersReducedMotion(),
      grid: { left: 8, right: 32, top: 8, bottom: 28, containLabel: true },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        valueFormatter: (value): string => durationLabel(Number(value) * 86_400, language),
      },
      xAxis: {
        type: 'value',
        name: t('analytics.chart.days'),
        nameLocation: 'middle',
        nameGap: 24,
        nameTextStyle: { color: colors.muted },
        axisLabel: { color: colors.muted },
        splitLine: { lineStyle: { color: colors.line } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: drawn.map((row) => nameOf(row.statusCode)),
        axisLabel: { color: colors.text },
        axisLine: { lineStyle: { color: colors.line } },
        axisTick: { show: false },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 28,
          data: drawn.map((row) => ({
            value: daysOf(row.averageSeconds ?? 0),
            itemStyle: { color: byCode.get(row.statusCode)?.color ?? NEUTRAL },
          })),
          ...(thresholds.size > 0
            ? {
                markLine: {
                  silent: true,
                  symbol: 'none',
                  lineStyle: { color: colors.muted, type: 'dashed' as const },
                  label: { color: colors.muted, position: 'insideEndTop' as const },
                  // Named by their statuses while that stays legible; past two lines, the days alone.
                  data: [...thresholds.entries()]
                    .sort(([a], [b]) => a - b)
                    .map(([days, names]) => ({
                      xAxis: days,
                      label: {
                        formatter:
                          thresholds.size > 2
                            ? daysLabel(days, language, 'short')
                            : `${names.join(', ')}: ${daysLabel(days, language, 'short')}`,
                      },
                    })),
                },
              }
            : {}),
        },
      ],
    };
  };

  return (
    <FigureCard
      errorFallback={t('analytics.error.load')}
      title={t('analytics.status.title')}
      description={t('analytics.status.description')}
      figure={figure}
      isEmpty={(data): boolean => data.every((row) => row.sampleCount === 0)}
      emptyMessage={t('analytics.status.empty')}
      action={
        options.length > 0 ? (
          <MultiSelect
            className="w-full sm:w-56"
            ariaLabel={t('analytics.status.select')}
            placeholder={t('analytics.status.all')}
            options={options}
            selected={selected}
            onChange={setSelected}
          />
        ) : null
      }
    >
      {(data): ReactNode => (
        <>
          <div aria-hidden="true" className="min-w-0 overflow-hidden">
            <EChart
              option={chart(data)}
              className="w-full"
              style={{ height: Math.max(140, data.filter((row) => row.sampleCount > 0).length * 44 + 56) }}
            />
          </div>
          <div className="overflow-x-auto">
            <Table aria-label={t('analytics.status.title')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('analytics.status.col.status')}</TableHead>
                  <TableHead className="text-right">{t('analytics.status.col.average')}</TableHead>
                  <TableHead className="text-right">{t('analytics.status.col.stays')}</TableHead>
                  <TableHead className="text-right">{t('analytics.status.col.threshold')}</TableHead>
                  <TableHead className="text-right">{t('analytics.status.col.overThreshold')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.map((row) => (
                  <TableRow key={row.statusCode}>
                    <TableCell>
                      <Badge
                        className="font-medium"
                        style={statusBadgeStyle(byCode.get(row.statusCode)?.color ?? NEUTRAL)}
                      >
                        {nameOf(row.statusCode)}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {row.averageSeconds === null || row.sampleCount === 0 ? (
                        <span className="text-muted-foreground">{t('analytics.status.noStays')}</span>
                      ) : (
                        durationLabel(row.averageSeconds, language)
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{row.sampleCount}</TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {row.thresholdDays === null || row.thresholdDays === undefined
                        ? NO_VALUE
                        : daysLabel(row.thresholdDays, language)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.overThresholdCount === null || row.overThresholdCount === undefined ? NO_VALUE : row.overThresholdCount}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="text-xs text-muted-foreground">{t('analytics.status.note')}</p>
          {data.some((row) => row.thresholdDays !== null && row.thresholdDays !== undefined) ? (
            <p className="text-xs text-muted-foreground">{t('analytics.status.thresholdNote')}</p>
          ) : null}
        </>
      )}
    </FigureCard>
  );
}
