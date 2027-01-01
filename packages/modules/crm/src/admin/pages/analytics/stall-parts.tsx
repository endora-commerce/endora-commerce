import { useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Settings2 } from 'lucide-react';
import type {
  OpportunityStallGroupKey,
  OpportunityStallValue,
  OpportunityWorkflowStatus,
  StallGroupBy,
} from '@endora-commerce/contracts';
import type { ChartColors } from '@endora-commerce/admin-kit/components';
import { useAuth } from '@endora-commerce/admin-kit/lib';
import { Button, Label, Select, TableCaption } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { NO_VALUE, moneyLabel, workflowStatusLabel } from '../../lib/labels.js';

/**
 * What the three stall figures share (`specs/224-crm-stalled-opportunities/` `contracts/admin-ui.md`
 * §3): the *Group by* control, a group's name, money — one line per currency, never a sum
 * of two, with the weighted value only where a status carries a win probability (FR-054) — the
 * table frame, the way to the workflow, and the chart's segment styles.
 */

export const STALL_GROUP_BY: readonly StallGroupBy[] = ['status', 'assignee', 'source', 'organization'];

const SOURCES = new Set(['manual', 'order', 'quote_request']);

/** The breakdown a figure is shown by, beside its title; named for its figure. */
export function StallGroupBySelect({
  value,
  onChange,
  figureTitle,
}: {
  value: StallGroupBy;
  onChange: (next: StallGroupBy) => void;
  figureTitle: string;
}): ReactNode {
  const t = useTranslation('crm');
  const id = useId();
  return (
    <div className="w-full space-y-1 sm:w-48">
      <Label htmlFor={id}>
        {t('analytics.stall.groupBy')}
        <span className="sr-only"> — {figureTitle}</span>
      </Label>
      <Select
        id={id}
        className="min-h-11 sm:min-h-9"
        value={value}
        onChange={(event): void => onChange(event.target.value as StallGroupBy)}
      >
        {STALL_GROUP_BY.map((option) => (
          <option key={option} value={option}>
            {t(`analytics.stall.groupBy.${option}`)}
          </option>
        ))}
      </Select>
    </div>
  );
}

/**
 * A figure's table: a scroller a keyboard can reach and scroll when the table is wider than the
 * card, named by the figure, with the figure's title as the table's caption for a screen reader.
 */
export function StallTable({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <div
      role="region"
      aria-label={title}
      tabIndex={0}
      className="b2b-table-scroll relative w-full overflow-auto rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <table className="w-full caption-bottom text-sm">
        <TableCaption className="sr-only">{title}</TableCaption>
        {children}
      </table>
    </div>
  );
}

/** A row's heading cell — the group, a period, or the totals. */
export function RowHeader({ children, className }: { children: ReactNode; className?: string }): ReactNode {
  return (
    <th scope="row" className={['p-2 text-left align-middle font-normal', className].filter(Boolean).join(' ')}>
      {children}
    </th>
  );
}

/** Counts in the reader's language, as the screen's other figures write them. */
export function useCountLabel(): (count: number) => string {
  const { language } = useAppLanguage();
  const format = new Intl.NumberFormat(language);
  return (count) => format.format(count);
}

/**
 * A group's name as the screen says it: a status in the viewer's language (the server's name
 * when the workflow could not be read), a representative or an organization as the server named
 * them, a source in this module's words, and the unassigned as such.
 */
export function useStallGroupName(
  statuses: readonly OpportunityWorkflowStatus[] | null,
): (key: OpportunityStallGroupKey) => string {
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  return (key) => {
    if (key.kind === 'status') {
      const status = statuses?.find((candidate) => candidate.code === key.id);
      return status ? workflowStatusLabel(status, language) : key.name || key.id || NO_VALUE;
    }
    if (key.kind === 'assignee') {
      if (key.id === null) return t('analytics.stall.unassigned');
      return key.name || t('analytics.reps.unknown');
    }
    if (key.kind === 'source') return key.id && SOURCES.has(key.id) ? t(`opportunity.source.${key.id}`) : key.id || NO_VALUE;
    return key.name || t('analytics.stall.unknownOrganization');
  };
}

/**
 * Whether no open status has an alert threshold, so nothing can stall — known only once the
 * workflow has been read, judged as the stalled list judges it.
 */
export function noThresholdIn(statuses: readonly OpportunityWorkflowStatus[] | null): boolean {
  return (
    statuses !== null &&
    !statuses.some((status) => status.kind === 'open' && (status.stallThresholdDays ?? null) !== null)
  );
}

/** The way to the workflow where thresholds are set — for whoever may change it, as on the list. */
export function SetThresholdsLink(): ReactNode {
  const t = useTranslation('crm');
  const { hasPermission } = useAuth();
  if (!hasPermission('crm:configure')) return null;
  return (
    <Button variant="outline" className="min-h-11 sm:min-h-9" asChild>
      <Link to="/crm/workflow">
        <Settings2 aria-hidden="true" />
        {t('opportunity.stalled.empty.noThresholdAction')}
      </Link>
    </Button>
  );
}

/**
 * Money of one bucket: a line per currency, its weighted value under it when there is one, and
 * how many of its opportunities have no probability (FR-054) — also on a currency line with none
 * weighted while another currency of the bucket is weighted. With nothing weighted at all, the
 * figure's note says so instead.
 */
export function StallValues({ values }: { values: readonly OpportunityStallValue[] }): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('crm');
  const count = useCountLabel();
  if (values.length === 0) return NO_VALUE;
  const someWeighted = values.some((value) => value.weighted !== null);
  return (
    <ul className="space-y-1">
      {values.map((value) => (
        <li key={value.currency} className="whitespace-nowrap">
          <span className="block">{moneyLabel(value.total, value.currency, language)}</span>
          {value.weighted !== null ? (
            <span className="block text-xs text-muted-foreground">
              {t('analytics.stall.weighted', { amount: moneyLabel(value.weighted, value.currency, language) })}
            </span>
          ) : null}
          {someWeighted && value.unweightedCount > 0 ? (
            <span className="block text-xs text-muted-foreground">
              {t('analytics.stall.unweighted', { count: count(value.unweightedCount) })}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * Whether any money in a figure could be weighted. With none — no status in it carries a win
 * probability — the card says where to set one instead of showing a 0 (FR-054).
 */
export function anyWeighted(values: Iterable<readonly OpportunityStallValue[]>): boolean {
  for (const list of values) if (list.some((value) => value.weighted !== null)) return true;
  return false;
}

/** Whether a figure holds any money at all — the probability note is about money. */
export function anyValue(values: Iterable<readonly OpportunityStallValue[]>): boolean {
  for (const list of values) if (list.length > 0) return true;
  return false;
}

/**
 * The note a figure without a single weighted value carries, with the way to the workflow for
 * whoever may set a probability there.
 */
export function NoProbabilityNote({ show }: { show: boolean }): ReactNode {
  const t = useTranslation('crm');
  const { hasPermission } = useAuth();
  if (!show) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {t('analytics.stall.noProbability')}
      {hasPermission('crm:configure') ? (
        <>
          {' '}
          <Link to="/crm/workflow" className="font-medium text-primary underline-offset-4 hover:underline">
            {t('analytics.stall.setProbabilities')}
          </Link>
        </>
      ) : null}
    </p>
  );
}

/**
 * Two buckets' money in one, **within** each currency — in cents, so no float drifts — and
 * never across. A weighted value is kept where either side had one.
 */
export function addStallValues(
  ...lists: ReadonlyArray<readonly OpportunityStallValue[]>
): OpportunityStallValue[] {
  const byCurrency = new Map<string, { total: number; weighted: number | null; unweighted: number }>();
  for (const list of lists) {
    for (const value of list) {
      const entry = byCurrency.get(value.currency) ?? { total: 0, weighted: null, unweighted: 0 };
      entry.total += Math.round(Number(value.total) * 100);
      if (value.weighted !== null) entry.weighted = (entry.weighted ?? 0) + Math.round(Number(value.weighted) * 100);
      entry.unweighted += value.unweightedCount;
      byCurrency.set(value.currency, entry);
    }
  }
  return [...byCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, entry]) => ({
      currency,
      total: (entry.total / 100).toFixed(2),
      weighted: entry.weighted === null ? null : (entry.weighted / 100).toFixed(2),
      unweightedCount: entry.unweighted,
    }));
}

/**
 * A pattern over a segment, so two series that differ by more than colour stay apart for a
 * reader who does not tell the colours apart.
 */
export const STALL_DECAL = {
  symbol: 'rect',
  symbolSize: 1,
  dashArrayX: [1, 0],
  dashArrayY: [2, 3],
  rotation: -Math.PI / 4,
  color: 'rgba(255, 255, 255, 0.55)',
};

/** A segment of a bar, kept apart from the next by a hairline of the card's own colour. */
export function segmentStyle(colors: ChartColors, color: string, patterned = false): Record<string, unknown> {
  return {
    color,
    borderColor: colors.surface,
    borderWidth: 1,
    ...(patterned ? { decal: STALL_DECAL } : {}),
  };
}

/** The second series of a figure: a lighter, patterned tint of the first, not a grey. */
export function tintStyle(colors: ChartColors): Record<string, unknown> {
  return { ...segmentStyle(colors, colors.bar, true), opacity: 0.45 };
}
