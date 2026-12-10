import { Fragment, type ReactNode } from 'react';
import {
  arrangeLineGroups,
  interleaveSeparators,
  lineAmountHalfUp,
  moneySum,
  taxAmountHalfUp,
  vatByRate,
  type LineGroup,
  type PlaceableSeparator,
} from '@endora-commerce/contracts';
import { tForLocale, type MessageKey } from '../../lib/i18n/messages';
import { formatMoney } from '../../lib/i18n/money';

/**
 * Feature 159 — a document's line groups, read-only, inside an existing
 * `<tbody>` (`specs/159-quote-request-item-groups/contracts/ui.md` §3).
 *
 * For each non-empty group, in order: a heading row, the page's own line rows
 * (`renderRow`), and a summary row; then the ungrouped lines under *Other
 * items*. With no non-empty group it renders the line rows alone, so a document
 * never grouped renders exactly the markup it always did (SC-004). A server
 * component: no control of any kind changes a group.
 */

export interface GroupableLine {
  readonly id: string;
  readonly groupId?: string | null;
  readonly position?: number;
}

/** A section's totals by a page's own rule; `null` = the rule cannot total it. */
export interface SectionTotals {
  readonly count: number;
  readonly net: number | null;
  readonly vat: number | null;
  readonly gross: number | null;
}

/** The quote page's rule: agreed prices on every line, else desired prices on every line, else none. */
export function quoteSectionTotals(
  lines: ReadonlyArray<{ quantity: number; agreedUnitPrice: number | null; desiredUnitPrice: number | null }>,
  taxRate: number,
): SectionTotals {
  // Exact decimal arithmetic (issue #417): the VAT on the net total, half-up.
  const sum = (pick: (line: (typeof lines)[number]) => number | null): string | null =>
    lines.every((line) => pick(line) !== null)
      ? moneySum(lines.map((line) => lineAmountHalfUp(pick(line)!, line.quantity)))
      : null;
  const net = sum((line) => line.agreedUnitPrice) ?? sum((line) => line.desiredUnitPrice);
  if (lines.length === 0 || net === null) return { count: lines.length, net: null, vat: null, gross: null };
  const vat = taxAmountHalfUp(net, taxRate, 'fraction');
  return { count: lines.length, net: Number(net), vat: Number(vat), gross: Number(moneySum([net, vat])) };
}

/**
 * The order page's rule (feature 159, FR-031, as the owner's VAT ruling of
 * 2026-10-24 reads it — issue #428): net from each line's unit price and
 * quantity, VAT per rate on the sum of the nets at that rate (`vatByRate`, the
 * one method the order's own totals use), gross their sum. A line's `lineTotal`
 * is its own rounding and informational, so the summary does not add them up:
 * 36.29 + 4.31 is 40.60 where the section, 33.00 net at 23 %, is 40.59.
 */
export function orderSectionTotals(
  lines: ReadonlyArray<{ quantity: number; unitPrice: number; taxRate: number }>,
): SectionTotals {
  if (lines.length === 0) return { count: 0, net: null, vat: null, gross: null };
  // Exact decimal arithmetic (issue #417).
  const totals = vatByRate(
    lines.map((line) => ({ net: lineAmountHalfUp(line.unitPrice, line.quantity), rate: line.taxRate })),
    'fraction',
  );
  return { count: lines.length, net: Number(totals.net), vat: Number(totals.vat), gross: Number(totals.gross) };
}

/**
 * "3 items · net 120,00 zł · VAT 27,60 zł · gross 147,60 zł", in the page's
 * language. Amounts in the currency's own conventions unless the page formats
 * its money in a locale of its own (`moneyLocale`).
 */
export function sectionSummaryText(totals: SectionTotals, currency: string, locale: string, moneyLocale?: string): string {
  const t = tForLocale(locale);
  const form = new Intl.PluralRules(locale).select(totals.count);
  const itemsKey = `lineGroups.summary.items.${form}` as MessageKey;
  const parts = [t(itemsKey).replace('{count}', String(totals.count))];
  const money = (n: number): string => formatMoney(n, currency, moneyLocale);
  if (totals.net !== null) parts.push(t('lineGroups.summary.net').replace('{amount}', money(totals.net)));
  if (totals.vat !== null) parts.push(t('lineGroups.summary.vat').replace('{amount}', money(totals.vat)));
  if (totals.gross !== null) parts.push(t('lineGroups.summary.gross').replace('{amount}', money(totals.gross)));
  return parts.join(' · ');
}

/** Spec 208 — a separator as the customer reply carries it. */
export interface LineSeparatorRow extends PlaceableSeparator {
  readonly id: string;
  readonly title: string;
}

/**
 * Spec 208 (FR-023, `contracts/admin-ui.md` §4) — a separator's band: a
 * spanning row, weaker than a group heading, its title printed as typed and
 * wrapping. Storefront tokens only.
 */
function SeparatorRow(props: { separator: LineSeparatorRow; columnCount: number }): ReactNode {
  return (
    <tr className="line-separator">
      <th
        colSpan={props.columnCount}
        scope="rowgroup"
        className="bg-surface-alt text-fg font-semibold text-sm border-y border-line px-4 py-2 text-left break-words"
      >
        {props.separator.title}
      </th>
    </tr>
  );
}

export interface GroupedLineRowsProps<T extends GroupableLine> {
  readonly groups: readonly LineGroup[];
  /** The reply's lines, in its display order. */
  readonly lines: readonly T[];
  /** The table's column count, for the spanning rows. */
  readonly columnCount: number;
  readonly locale: string;
  readonly currency: string;
  readonly taxRate: number;
  readonly renderRow: (line: T) => ReactNode;
  /** A section's totals; the quote page's rule when absent. */
  readonly totals?: (lines: readonly T[]) => SectionTotals;
  /** The locale the page formats its money in; the currency's own when absent. */
  readonly moneyLocale?: string;
  /** Spec 208 — the representative's separators, placed among the lines; absent on an older backend. */
  readonly separators?: readonly LineSeparatorRow[];
}

export function GroupedLineRows<T extends GroupableLine>(props: GroupedLineRowsProps<T>): ReactNode {
  const { groups, lines, columnCount, locale, currency, renderRow } = props;
  const sections = arrangeLineGroups(groups, lines);
  // A separator of a group holding no line is hidden with that group (FR-023);
  // read as ungrouped it would print among someone else's lines.
  const shown = new Set(sections.flatMap((section) => (section.lines.length > 0 ? [section.group?.id ?? null] : [])));
  const separators = (props.separators ?? []).filter((separator) => shown.has(separator.groupId ?? null));
  const placed = interleaveSeparators(sections, separators, { omitEmptyGroups: true });
  const rowsOf = (section: (typeof placed)[number]): ReactNode =>
    section.rows.map((row) =>
      row.kind === 'line' ? (
        renderRow(row.line)
      ) : (
        <SeparatorRow key={`separator-${row.separator.id}`} separator={row.separator} columnCount={columnCount} />
      ),
    );
  if (!sections.some((section) => section.kind === 'group')) {
    if (separators.length === 0) return <>{lines.map((line) => renderRow(line))}</>;
    return <>{placed.map((section) => <Fragment key="ungrouped">{rowsOf(section)}</Fragment>)}</>;
  }
  const t = tForLocale(locale);
  const totalsOf =
    props.totals ??
    ((sectionLines: readonly T[]): SectionTotals =>
      quoteSectionTotals(sectionLines as unknown as Parameters<typeof quoteSectionTotals>[0], props.taxRate));
  return (
    <>
      {placed.map((section) => (
        <Fragment key={section.group?.id ?? 'ungrouped'}>
          <tr className="line-group__heading">
            <th colSpan={columnCount} scope="colgroup" style={{ textAlign: 'left' }}>
              {section.group?.name ?? t('lineGroups.otherItems')}
            </th>
          </tr>
          {rowsOf(section)}
          <tr className="line-group__summary">
            <td colSpan={columnCount} className="muted" style={{ fontSize: 12 }}>
              {sectionSummaryText(totalsOf(section.lines), currency, locale, props.moneyLocale)}
            </td>
          </tr>
        </Fragment>
      ))}
    </>
  );
}
