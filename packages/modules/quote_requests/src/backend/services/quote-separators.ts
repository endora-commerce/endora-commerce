import type { EntityManager } from '@mikro-orm/postgresql';
import { separatorsInLineSections, type QuoteRequestSeparator as QuoteRequestSeparatorReply } from '@endora-commerce/contracts';
import { QuoteRequestSeparator } from '../entities/quote-request-separator.entity.js';
import type { QuoteRequestRevisionSeparator } from '../entities/quote-request-revision.entity.js';
import type { PlannedLineGroup } from './line-grouping.js';
import type { SeparatorPlan } from './separator-placement.js';

/**
 * `specs/208-quote-line-editing/` (research R-2, R-3) — reading and writing a
 * quote's separators. The plan is `planSeparators`'; this writes it and reads
 * the rows back in display order. A separator is never a line, so nothing that
 * reads `quote_request_items` passes through here.
 */

/** The part of a group the display order reads. */
interface OrderedGroup {
  readonly id: string;
  readonly position: number;
  readonly name?: string;
}

/** A quote's separators, unordered; `orderSeparators` puts them in display order. */
export async function loadQuoteSeparators(em: EntityManager, quoteRequestId: string): Promise<QuoteRequestSeparator[]> {
  return em.find(QuoteRequestSeparator, { quoteRequestId }, { orderBy: { lineIndex: 'asc', ordinal: 'asc', id: 'asc' } });
}

/**
 * Display order: the sections as the lines are shown (groups by position, the
 * ungrouped section last), then the slot, then the ordinal. A separator naming
 * a group the quote no longer has reads as ungrouped.
 */
export function orderSeparators<S extends Pick<QuoteRequestSeparator, 'groupId' | 'lineIndex' | 'ordinal' | 'id'>>(
  separators: readonly S[],
  groups: readonly OrderedGroup[],
): S[] {
  const rank = new Map([...groups].sort((a, b) => a.position - b.position).map((group, index) => [group.id, index]));
  const rankOf = (separator: S) =>
    separator.groupId !== null ? (rank.get(separator.groupId) ?? rank.size) : rank.size;
  return [...separators].sort(
    (a, b) =>
      rankOf(a) - rankOf(b) ||
      a.lineIndex - b.lineIndex ||
      a.ordinal - b.ordinal ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** A stored separator as a reply carries it (`quoteRequestSeparatorSchema`). */
export function toSeparatorReply(row: QuoteRequestSeparator): QuoteRequestSeparatorReply {
  return { id: row.id, title: row.title, groupId: row.groupId ?? null, lineIndex: row.lineIndex, ordinal: row.ordinal };
}

/** A stored separator as a revision records it, with its group's name for the History (F12). */
export function toSeparatorSnapshot(
  row: QuoteRequestSeparator,
  groupById: ReadonlyMap<string, Pick<OrderedGroup, 'name'>>,
): QuoteRequestRevisionSeparator {
  const group = row.groupId !== null ? groupById.get(row.groupId) : undefined;
  return {
    id: row.id,
    title: row.title,
    groupId: group ? row.groupId : null,
    groupName: group?.name ?? null,
    lineIndex: row.lineIndex,
    ordinal: row.ordinal,
  };
}

/**
 * The separators a customer reply carries (FR-023 as amended, D2): those of a
 * section holding at least one product line — the customer is shown no empty
 * group, so no heading of one either. The rule is the contracts'
 * `separatorsInLineSections`, which the offer and the PDF apply too.
 */
export function customerSeparators<S extends Pick<QuoteRequestSeparator, 'groupId'>>(
  separators: readonly S[],
  lines: readonly { readonly groupId?: string | null | undefined }[],
): S[] {
  return separatorsInLineSections(separators, lines);
}

/**
 * Write a separator plan under the caller's row lock, after the groups (so a
 * planned group resolves to its row): removed rows go, kept rows are moved
 * and renamed in place, new rows are created. Through the unit of work only.
 */
export async function writeSeparators(
  em: EntityManager,
  quoteRequestId: string,
  stored: readonly QuoteRequestSeparator[],
  plan: SeparatorPlan,
  groupIdOf: (group: PlannedLineGroup) => string | null,
): Promise<void> {
  // command-coverage-ignore: runs only on the caller's `em` — inside the
  // `quote_request.modify` and `quote_request.create_on_behalf` Commands' `run`,
  // and inside `patchDraft`'s row lock beside its audit entry
  // `quote_request.patch_draft` — so the rows commit with that write's own audit
  // entry. Callers must run inside an audited Command or write their own audit entry.
  const byId = new Map(stored.map((row) => [row.id, row]));
  for (const id of plan.remove) {
    const row = byId.get(id);
    if (row) em.remove(row);
  }
  for (const entry of plan.keep) {
    const row = byId.get(entry.id);
    if (!row) continue;
    row.title = entry.title;
    row.groupId = groupIdOf(entry.group);
    row.lineIndex = entry.lineIndex;
    row.ordinal = entry.ordinal;
  }
  for (const entry of plan.create) {
    em.persist(
      em.create(QuoteRequestSeparator, {
        quoteRequestId,
        title: entry.title,
        groupId: groupIdOf(entry.group),
        lineIndex: entry.lineIndex,
        ordinal: entry.ordinal,
      }),
    );
  }
  await em.flush();
}
