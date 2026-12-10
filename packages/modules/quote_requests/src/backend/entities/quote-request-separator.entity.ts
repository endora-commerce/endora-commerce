import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * QuoteRequestSeparator — a titled heading row among a quote's lines
 * (`specs/208-quote-line-editing/` data-model §1.2, research R-2, R-3).
 *
 * Not a line: it has no product, quantity or price, so no reader of
 * `quote_request_items` — conversion, totals, the share refusal, the read
 * port — can count one (FR-021, FR-024, FR-025). It sits before the
 * `lineIndex`-th product line of its section (`groupId`, `null` = ungrouped;
 * `lineIndex = k` = after the last of `k` lines), several at one slot ordered
 * by `ordinal`. Written only inside the administrator's `modify` and
 * `createOnBehalf` and the customer's `patchDraft` (which only re-anchors),
 * under the quote's row lock; ordinals are rewritten as a set on every write.
 *
 * Classified `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')` as the
 * groups are: every read goes through the parent's visibility first and reads
 * separators by the quote id it already holds.
 */
@TransitivelyScoped('QuoteRequest', 'quoteRequestId')
@Entity({ tableName: 'quote_request_separators' })
export class QuoteRequestSeparator {
  [OptionalProps]?: 'id' | 'groupId' | 'lineIndex' | 'ordinal' | 'createdAt' | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  quoteRequestId!: string;

  /** The section's group (`quote_request_item_groups`, same quote); `null` = ungrouped. On delete set null. */
  @Property({ type: 'uuid', nullable: true })
  groupId: string | null = null;

  /** Before the `lineIndex`-th product line of its section; `k` = after the last. */
  @Property({ type: 'integer' })
  lineIndex: number = 0;

  /** Order among the separators of one `(groupId, lineIndex)` slot. */
  @Property({ type: 'integer' })
  ordinal: number = 0;

  /** Trimmed, 1–120 characters. Plain operator text, never translated. */
  @Property({ type: 'string', length: 120 })
  title!: string;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
