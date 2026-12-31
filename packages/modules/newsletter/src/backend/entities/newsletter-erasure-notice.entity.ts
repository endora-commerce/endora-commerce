import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * NewsletterErasureNotice — issue #3755. The e-mail that tells an erased subscriber's address that it is off
 * the list and that a proof of its consents is kept, waiting to be sent.
 *
 * Written by the erasure Command on its own transaction, so a rollback leaves none; sent after the commit, by
 * the `newsletter.erasure-notice` queue or at once where there is none. **It holds the erased address, and
 * only for as long as the message is on its way**: the row is deleted once the message is sent or given up,
 * and the delivery records of the message lose the address at the same time (`finishedAt` marks a row whose
 * message has reached that state and whose clean-up is still to finish).
 *
 * One waits per address at most (`email` is unique): an erasure of the address beside another adds none.
 * Global, as `newsletter_suppressions` is: it outlives the subscriber, whose tenant scope went with it, and
 * nobody reads it but the sender.
 */
@GlobalEntity()
@Entity({ tableName: 'newsletter_erasure_notices' })
export class NewsletterErasureNotice {
  [OptionalProps]?: 'salesChannelId' | 'language' | 'claimedAt' | 'finishedAt' | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 320 })
  @Unique()
  email!: string;

  /** The subscriber's sales channel, which the message is written for; `null`: the default one. */
  @Property({ type: 'uuid', fieldName: 'sales_channel_id', nullable: true })
  salesChannelId: string | null = null;

  /** The subscriber's language; `null`: the channel's default. */
  @Property({ type: 'string', length: 16, nullable: true })
  language: string | null = null;

  /** Until when the proof is kept, as the archive stored it. */
  @Property({ type: 'datetime', fieldName: 'kept_until' })
  keptUntil!: Date;

  /**
   * When an attempt took the notice, on its own short transaction, before handing the message to the
   * transport; cleared again when that attempt reports a failure. A notice claimed longer than the repair
   * window is taken as sent: its attempt stopped after the claim, and a second message is worse than none.
   */
  @Property({ type: 'datetime', fieldName: 'claimed_at', nullable: true })
  claimedAt: Date | null = null;

  /** When the message was sent or given up; the row and the address go right after. */
  @Property({ type: 'datetime', fieldName: 'finished_at', nullable: true })
  finishedAt: Date | null = null;

  @Property({ type: 'datetime', fieldName: 'created_at', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
