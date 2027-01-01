import type { AdminQuoteRequestDerivationDraft, RelatedQuote, RfqStatus } from '@endora-commerce/contracts';
import { defaultBaseQuoteOnShare } from './base-quote-choice.js';

/**
 * `specs/219-quote-base-document/` T016 (FR-002, FR-004, FR-010, contracts/admin-api.md §1) — the
 * prefill of the create screen for a quote based on another one. Pure: the base quote as read,
 * what is still usable, and the answer. Reads nothing and writes nothing.
 *
 * The header note is copied only when an operator wrote it: the customer's own remarks share the
 * field, and must not come back to them as the operator's note.
 *
 * Never in it, not even as `null`: the customer's proposed prices, the validity (the screen uses
 * `create-defaults`, FR-005), the revision history.
 */
export interface DerivationDraftInput {
  readonly base: RelatedQuote & {
    readonly organizationId: string;
    readonly customerAccountId: string;
    readonly payerOrganizationId: string | null;
    readonly salesChannelId: string | null;
    readonly currency: string;
    readonly headerNote: string | null;
    /** Whether an operator wrote that note (`header-note-author.ts`). */
    readonly headerNoteIsOperators: boolean;
  };
  /** The base's groups, by position. */
  readonly groups: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** The base's lines in display order. */
  readonly lines: ReadonlyArray<{
    readonly id: string;
    readonly productId: string;
    readonly productName: string;
    readonly variantId: string | null;
    readonly variantLabel: string | null;
    readonly packagingUnitName: string | null;
    readonly packagingUnitBaseQuantity: number | null;
    readonly quantity: number;
    readonly agreedUnitPrice: number | null;
    readonly lineNote: string | null;
    readonly lineDescription: string | null;
    readonly groupId: string | null;
  }>;
  /** The base's separators: before the `lineIndex`-th line of their section. */
  readonly separators: ReadonlyArray<{ readonly title: string; readonly groupId: string | null; readonly lineIndex: number }>;
  /** Whether the caller may still use each line, in order: its product exists and is visible to them. */
  readonly usable: readonly boolean[];
  /** The base's contact, while still eligible under `specs/199-quote-request-parties/`. */
  readonly contactEligible: boolean;
  /** The base's payer, while still a candidate of its branch. */
  readonly payerIsCandidate: boolean;
  /** The base's channel, while still an active channel of the Organization. */
  readonly channelActive: boolean;
  /**
   * A's stored custom-field values, every one, as the administrator's detail of A answers them. Not
   * filtered by what the caller may write: the create Command validates the bag with the caller's
   * rules on save, as for any operator quote.
   */
  readonly customFieldValues: Record<string, unknown>;
}

export function buildDerivationDraft(input: DerivationDraftInput): AdminQuoteRequestDerivationDraft {
  const { base } = input;
  const keyOf = new Map(input.groups.map((group, index) => [group.id, `g${index + 1}`]));
  const kept = input.lines.filter((_, index) => input.usable[index] === true);
  // A separator keeps its place among the lines that remain: before the first remaining line that
  // followed it in its section, so one whose lines were all left out moves before the next one.
  const separators = input.separators.map((separator) => {
    const section = input.lines.filter((line) => (line.groupId ?? null) === (separator.groupId ?? null));
    const before = section.slice(0, separator.lineIndex);
    return {
      title: separator.title,
      groupKey: separator.groupId === null ? null : (keyOf.get(separator.groupId) ?? null),
      lineIndex: before.filter((line) => kept.includes(line)).length,
    };
  });
  return {
    baseQuote: { id: base.id, businessId: base.businessId, status: base.status as RfqStatus },
    organizationId: base.organizationId,
    customerAccountId: input.contactEligible ? base.customerAccountId : null,
    payerOrganizationId: input.payerIsCandidate ? base.payerOrganizationId : null,
    salesChannelId: input.channelActive ? base.salesChannelId : null,
    currency: base.currency,
    headerNote: base.headerNoteIsOperators ? base.headerNote : null,
    customFieldValues: input.customFieldValues,
    groups: input.groups.map((group) => ({ key: keyOf.get(group.id)!, name: group.name })),
    lines: kept.map((line) => ({
      baseLineId: line.id,
      productId: line.productId,
      productName: line.productName,
      variantId: line.variantId,
      variantLabel: line.variantLabel,
      packagingUnitName: line.packagingUnitName,
      packagingUnitBaseQuantity: line.packagingUnitBaseQuantity,
      quantity: line.quantity,
      agreedUnitPrice: line.agreedUnitPrice,
      lineNote: line.lineNote,
      lineDescription: line.lineDescription,
      groupKey: line.groupId === null ? null : (keyOf.get(line.groupId) ?? null),
    })),
    separators,
    leftOutLines: input.lines
      .filter((_, index) => input.usable[index] !== true)
      .map((line) => ({ productName: line.productName, variantLabel: line.variantLabel })),
    baseQuoteOnShareDefault: defaultBaseQuoteOnShare(base.status as RfqStatus),
  };
}
