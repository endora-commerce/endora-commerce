import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import type { OpportunityWorkflowStatus } from '@endora-commerce/contracts';
import { Card, DateInput, Label, PageHeader, Select } from '@endora-commerce/admin-kit/ui';
import { RANGE_PRESETS, isDayRange, presetRange, type DayRange, type RangePreset } from '@endora-commerce/admin-kit/lib';
import { crmApi } from '../api.js';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import type { AnalyticsFilters, StalledNowFilters } from '../analytics-api.js';
import { AssigneeLookup, SalesChannelLookup } from '../components/LookupPickers.js';
import { calendarDateIn } from '../lib/analytics-format.js';
import { calendarDateLabel } from '../lib/labels.js';
import { ReportingTimeZoneContext } from '../lib/reporting-time-zone.js';
import { AverageValueCard } from './analytics/AverageValueCard.js';
import { HandlingTimeCard } from './analytics/HandlingTimeCard.js';
import { RepEffectivenessCard } from './analytics/RepEffectivenessCard.js';
import { StalledNowCard } from './analytics/StalledNowCard.js';
import { StallOutcomesCard } from './analytics/StallOutcomesCard.js';
import { StallTrendCard } from './analytics/StallTrendCard.js';
import { TimeInStatusCard } from './analytics/TimeInStatusCard.js';
import { TopOpportunitiesCard } from './analytics/TopOpportunitiesCard.js';

/**
 * CRM analytics (User Story 13; `contracts/admin-api.md` §12): five figures
 * over a range of days — how long an Opportunity takes from creation to
 * closing, how long it stays in each status, which Sales Reps win the most,
 * which Opportunities are worth the most, and what an Opportunity is worth on
 * average.
 *
 * **One set of filters, five independent figures.** The range, the Sales
 * Channel and the Sales Rep narrow every figure; each figure is its own read
 * with its own loading, empty and failed state, so one slow or failed figure
 * does not take the others with it. A change of filter applies at once — there
 * is nothing to press.
 *
 * **A chart is never the only carrier.** Each chart is hidden from assistive
 * technology and sits above a table of the same numbers; the two figures whose
 * substance is a list (the most valuable Opportunities, the average per
 * currency) are tables only.
 *
 * **Money is shown per currency**, as the endpoints answer it. Nothing on this
 * screen adds two currencies.
 *
 * **Days and months are the reporting time zone's** (issues #474, #475): every
 * figure names the zone the server counted in, the screen says it under the
 * filters, and the presets take "today" from that zone's calendar rather than
 * this computer's.
 *
 * **Stalled opportunities** (`specs/224-crm-stalled-opportunities/` FR-050 –
 * FR-057) is a section of its own under the grid: what stalls now, whatever the
 * range, then the stalls recorded in the range and what became of them. Those
 * two exist only from the first recorded stall on, and the section says from
 * when.
 *
 * The screen opens on `crm:analytics`. The status names and the two pickers
 * are read from `crm:read` endpoints, which that code's `requires` names; a
 * role holding the analytics code alone still gets every figure, with status
 * codes in place of names.
 */
export function AnalyticsPage(): ReactNode {
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  const ids = useId();
  const [preset, setPreset] = useState<RangePreset>('thisMonth');
  const [range, setRange] = useState<DayRange>(() => presetRange('thisMonth'));
  const [salesChannelId, setSalesChannelId] = useState<string | null>(null);
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<OpportunityWorkflowStatus[] | null>(null);
  // The zone the server counted in, as the figures name it (issues #474, #475).
  const [timeZone, setTimeZone] = useState<string | null>(null);
  const reportTimeZone = useCallback((zone: string): void => setTimeZone(zone), []);
  // The earliest stall the reader may see, as *Stalls over time* answers it (FR-057):
  // `undefined` until it has, `null` while nothing has been recorded.
  const [firstRecordedAt, setFirstRecordedAt] = useState<string | null | undefined>(undefined);
  const reportFirstRecorded = useCallback((first: string | null): void => setFirstRecordedAt(first), []);

  // A preset means days of the reporting time zone's calendar: once the zone is
  // known — or if it changes — the preset on screen is taken again in it. A
  // range of the operator's own is theirs and is left alone.
  useEffect(() => {
    if (!timeZone || preset === 'custom') return;
    const next = presetRange(preset, { timeZone });
    setRange((previous) => (previous.from === next.from && previous.to === next.to ? previous : next));
  }, [timeZone, preset]);

  useEffect(() => {
    let current = true;
    crmApi
      .getWorkflow()
      .then((workflow) => {
        if (current) setStatuses([...workflow.statuses].sort((a, b) => a.weight - b.weight));
      })
      // Without the workflow the figures are still right; a status is then
      // named by its code and cannot be chosen.
      .catch(() => undefined);
    return (): void => {
      current = false;
    };
  }, []);

  const valid = isDayRange(range);
  const filters = useMemo<AnalyticsFilters | null>(
    () =>
      valid
        ? { from: range.from, to: range.to, salesChannelId, assignedAdminUserId: assigneeId }
        : null,
    [valid, range.from, range.to, salesChannelId, assigneeId],
  );
  // *Stalled now* is now: the range does not narrow it, the channel and the rep do.
  const nowFilters = useMemo<StalledNowFilters>(
    () => ({ salesChannelId, assignedAdminUserId: assigneeId }),
    [salesChannelId, assigneeId],
  );

  const presetLabel: Record<RangePreset, string> = {
    thisMonth: t('analytics.filter.range.thisMonth'),
    lastMonth: t('analytics.filter.range.lastMonth'),
    last90Days: t('analytics.filter.range.last90Days'),
    thisYear: t('analytics.filter.range.thisYear'),
    custom: t('analytics.filter.range.custom'),
  };

  const choosePreset = (next: RangePreset): void => {
    setPreset(next);
    // "Custom" keeps the days on screen: they are where the operator starts from.
    if (next !== 'custom') setRange(presetRange(next, { timeZone }));
  };
  const editRange = (patch: Partial<DayRange>): void => {
    setPreset('custom');
    setRange((previous) => ({ ...previous, ...patch }));
  };

  const rangeId = `${ids}-range`;
  const fromId = `${ids}-from`;
  const toId = `${ids}-to`;
  const invalidId = `${ids}-invalid`;

  return (
    <ReportingTimeZoneContext.Provider value={reportTimeZone}>
      <PageHeader title={t('analytics.title')} />

      <Card className="mb-6 p-4 sm:p-6">
        <form
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5"
          aria-label={t('analytics.filter.label')}
          onSubmit={(event): void => event.preventDefault()}
        >
          <div className="space-y-1">
            <Label htmlFor={rangeId}>{t('analytics.filter.range')}</Label>
            <Select
              id={rangeId}
              className="min-h-11 sm:min-h-9"
              value={preset}
              onChange={(event): void => choosePreset(event.target.value as RangePreset)}
            >
              {RANGE_PRESETS.map((option) => (
                <option key={option} value={option}>
                  {presetLabel[option]}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            {/* No min / max on the two days: the range's own sentence below names an inverted range once,
                for both fields, rather than each field adding a bound error of its own (#1881). */}
            <Label htmlFor={fromId}>{t('analytics.filter.from')}</Label>
            <DateInput
              id={fromId}
              className="min-h-11 sm:min-h-9"
              value={range.from}
              aria-invalid={!valid}
              aria-describedby={valid ? undefined : invalidId}
              onChange={(picked): void => editRange({ from: picked })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={toId}>{t('analytics.filter.to')}</Label>
            <DateInput
              id={toId}
              className="min-h-11 sm:min-h-9"
              value={range.to}
              aria-invalid={!valid}
              aria-describedby={valid ? undefined : invalidId}
              onChange={(picked): void => editRange({ to: picked })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${ids}-channel`}>{t('analytics.filter.salesChannel')}</Label>
            <SalesChannelLookup
              id={`${ids}-channel`}
              ariaLabel={t('analytics.filter.salesChannel')}
              value={salesChannelId}
              onChange={setSalesChannelId}
              placeholder={t('analytics.filter.salesChannelAny')}
              emptyMessage={t('opportunity.picker.salesChannelEmpty')}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${ids}-assignee`}>{t('analytics.filter.assignee')}</Label>
            <AssigneeLookup
              id={`${ids}-assignee`}
              ariaLabel={t('analytics.filter.assignee')}
              value={assigneeId}
              onChange={setAssigneeId}
              placeholder={t('analytics.filter.assigneeAny')}
              emptyMessage={t('assignment.picker.empty')}
            />
          </div>
          {/* Mounted before it has text, so the message is announced when it appears. */}
          <p
            id={invalidId}
            role="alert"
            className={valid ? 'sr-only' : 'text-sm text-destructive sm:col-span-2 lg:col-span-5'}
          >
            {valid ? '' : t('analytics.filter.invalidRange')}
          </p>
          {timeZone ? (
            <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-5">
              {t('analytics.timeZone', { zone: timeZone })}
            </p>
          ) : null}
        </form>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <HandlingTimeCard filters={filters} />
        <AverageValueCard filters={filters} />
        <TimeInStatusCard filters={filters} statuses={statuses} />
        <RepEffectivenessCard filters={filters} />
        <TopOpportunitiesCard filters={filters} />
      </div>

      <section aria-labelledby={`${ids}-stalls`} className="mt-10 space-y-4">
        <div className="space-y-1">
          <h2 id={`${ids}-stalls`} className="text-lg font-semibold tracking-tight">
            {t('analytics.stall.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('analytics.stall.dayNote')}</p>
          {/* The line's height is kept while it has no date yet, so the cards under it do not jump. */}
          <p className="min-h-5 text-sm text-muted-foreground">
            {firstRecordedAt
              ? t('analytics.stall.recordedFrom', {
                  date: calendarDateLabel(calendarDateIn(firstRecordedAt, timeZone), language),
                })
              : null}
          </p>
        </div>
        <div className="grid gap-6 lg:grid-cols-2">
          {/* Stalled now does not take the range, so it answers whatever the range fields hold. */}
          <StalledNowCard filters={nowFilters} statuses={statuses} />
          <StallTrendCard filters={filters} statuses={statuses} timeZone={timeZone} onFirstRecorded={reportFirstRecorded} />
          <StallOutcomesCard filters={filters} statuses={statuses} firstRecordedAt={firstRecordedAt} />
        </div>
      </section>
    </ReportingTimeZoneContext.Provider>
  );
}

export default AnalyticsPage;
