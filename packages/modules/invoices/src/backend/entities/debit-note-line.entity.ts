import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One line of a debit note (issue #2787, PR 3): the damages withheld on one
 * order line, named in the document's language at issue. No quantity, no VAT.
 * Read only through its note, as an invoice line is through its invoice.
 */
@GlobalEntity()
@Entity({ tableName: 'debit_note_lines' })
@Index({ properties: ['debitNoteId', 'ordinal'] })
export class DebitNoteLine {
  [OptionalProps]?: 'id' | 'orderItemId' | 'secondaryName';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  debitNoteId!: string;

  @Property({ type: 'integer' })
  ordinal!: number;

  @Property({ type: 'uuid', nullable: true })
  orderItemId?: string | null = null;

  @Property({ type: 'string', length: 512 })
  name!: string;

  /** Issue #3389 — the name in the note's second language. */
  @Property({ type: 'string', length: 512, nullable: true })
  secondaryName?: string | null = null;

  /** Gross, above 0. */
  @Property({ type: 'decimal', precision: 14, scale: 2 })
  amount!: string;
}
