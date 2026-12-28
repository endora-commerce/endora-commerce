import { useId, type ReactNode } from 'react';
import type {
  OpportunityStallGroupKey,
  OpportunityStallValue,
  OpportunityWorkflowStatus,
  StallGroupBy,
} from '@endora-commerce/contracts';
import { Label, Select } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { NO_VALUE, moneyLabel, workflowStatusLabel } from '../../lib/labels.js';

/**
 * What the three stall figures share (`specs/224-crm-stalled-opportunities/` `contracts/admin-ui.md`
 * §3): the *Group by* control, a group's name, and money — one line per currency, never a sum
 * of two, with the weighted value only where a status carries a win probability (FR-054).
 */

export const STALL_GROUP_BY: readonly StallGroupBy[] = ['status', 'assignee', 'source', 'organization'];

const SOURCES = new Set(['manual', 'order', 'quote_request']);

/** The breakdown a figure is shown by, beside its title. */
export function StallGroupBySelect({
  value,
  onChange,
}: {
  value: StallGroupBy;
  onChange: (next: StallGroupBy) => void;
}): ReactNode {
  const t = useTranslation('crm');
  const id = useId();
  return (
    <div className="w-full space-y-1 sm:w-48">
      <Label htmlFor={id}>{t('analytics.stall.groupBy')}</Label>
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

/** Money of one bucket: a line per currency, its weighted value under it when there is one. */
export function StallValues({ values }: { values: readonly OpportunityStallValue[] }): ReactNode {
  const t = useTranslation('crm');
  if (values.length === 0) return NO_VALUE;
  return (
    <ul className="space-y-1">
      {values.map((value) => (
        <li key={value.currency} className="whitespace-nowrap">
          <span className="block">{moneyLabel(value.total, value.currency)}</span>
          {value.weighted !== null ? (
            <span className="block text-xs text-muted-foreground">
              {t('analytics.stall.weighted', { amount: moneyLabel(value.weighted, value.currency) })}
            </span>
          ) : null}
          {value.weighted !== null && value.unweightedCount > 0 ? (
            <span className="block text-xs text-muted-foreground">
              {t('analytics.stall.unweighted', { count: value.unweightedCount })}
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

/** The note a figure without a single weighted value carries. */
export function NoProbabilityNote({ show }: { show: boolean }): ReactNode {
  const t = useTranslation('crm');
  return show ? <p className="text-xs text-muted-foreground">{t('analytics.stall.noProbability')}</p> : null;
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
