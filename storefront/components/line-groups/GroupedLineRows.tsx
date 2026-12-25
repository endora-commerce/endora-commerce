import { Fragment, type ReactNode } from 'react';
import {
  arrangeLineGroups,
  interleaveSeparators,
  lineAmountHalfUp,
  moneySum,
  vatByRate,
  type LineGroup,
  type PlaceableSeparator,
  type QuoteTaxRateStatus,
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

/** What a quote reply says about its VAT (issue #3166); an absent status is one rate. */
export interface QuoteTaxRates {
  readonly taxRate?: number;
  readonly taxRateStatus?: QuoteTaxRateStatus;
}

export interface QuoteSectionTotals extends SectionTotals {
  /** The VAT rows to print: one per rate; none on a quote with no VAT, or whose VAT is not known. */
  readonly vatRows: ReadonlyArray<{ readonly rate: number; readonly vat: number }>;
}

/** The quote page's rule: agreed prices on every line, else desired prices on every line, else none. */
export function quoteSectionTotals(
  lines: ReadonlyArray<{
    quantity: number;
    agreedUnitPrice: number | null;
    desiredUnitPrice: number | null;
    taxRate?: number;
  }>,
  quote: QuoteTaxRates,
): QuoteSectionTotals {
  const none = { count: lines.length, net: null, vat: null, gross: null, vatRows: [] };
  // Exact decimal arithmetic (issue #417): the VAT per rate, on the sum of the
  // nets at that rate, half-up.
  const amounts = (pick: (line: (typeof lines)[number]) => number | null): string[] | null =>
    lines.every((line) => pick(line) !== null) ? lines.map((line) => lineAmountHalfUp(pick(line)!, line.quantity)) : null;
  const nets = amounts((line) => line.agreedUnitPrice) ?? amounts((line) => line.desiredUnitPrice);
  if (lines.length === 0 || nets === null) return none;
  const status = quote.taxRateStatus ?? 'single';
  const rates = lines.map((line) => (status === 'mixed' ? line.taxRate : (quote.taxRate ?? 0)));
  if (status === 'unknown' || rates.some((rate) => rate === undefined)) {
    return { ...none, net: Number(moneySum(nets)) };
  }
  const totals = vatByRate(
    nets.map((net, index) => ({ net, rate: rates[index]! })),
    'fraction',
  );
  const rows = totals.rows.map((row) => ({ rate: Number(row.rate), vat: Number(row.vat) }));
  return {
    count: lines.length,
    net: Number(totals.net),
    vat: Number(totals.vat),
    gross: Number(totals.gross),
    vatRows: rows.length > 1 ? rows : rows.filter((row) => row.rate > 0),
  };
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
 * spanning row, weaker than a group heading, its title printed as typed (the
 * table header's uppercase and tracking undone, Q-5) and wrapping anywhere.
 * No fill. Storefront tokens only.
 */
function SeparatorRow(props: { separator: LineSeparatorRow; columnCount: number }): ReactNode {
  return (
    <tr className="line-separator">
      <th
        colSpan={props.columnCount}
        scope="rowgroup"
        className="normal-case tracking-normal text-[13px] font-semibold text-fg-soft border-y border-line px-4 py-2 text-left [overflow-wrap:anywhere]"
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
  /** The quote's rates, for its own totals rule; unused where `totals` is given. */
  readonly taxRates?: QuoteTaxRates;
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
  // A separator of a section holding no line is hidden with it (FR-023);
  // `omitEmptyGroups` drops it rather than re-homing it.
  const separators = props.separators ?? [];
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
      quoteSectionTotals(sectionLines as unknown as Parameters<typeof quoteSectionTotals>[0], props.taxRates ?? {}));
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
