import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { InlineRichText, NewsletterConsentSource, NewsletterConsentType } from '@endora-commerce/contracts';
import { TransitivelyScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * NewsletterSubscriberConsent — feature 196 (`specs/196-newsletter-consents/`
 * data-model §3). One consent a subscriber gave in one accepted submission: the
 * code, and the text exactly as it was shown, in the language it was shown in.
 *
 * It has no tenant key of its own: it is reachable only through its
 * subscriber, whose customer scope it inherits, so an Organization merge that
 * re-points the subscriber moves it too. Erased with the subscriber (the
 * foreign key cascades); never updated except `withdrawnAt`.
 */
@TransitivelyScoped('NewsletterSubscriber', 'subscriberId')
@Entity({ tableName: 'newsletter_subscriber_consents' })
export class NewsletterSubscriberConsent {
  [OptionalProps]?: 'salesChannelId' | 'withdrawnAt' | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid', fieldName: 'subscriber_id' })
  subscriberId!: string;

  @Property({ type: 'string', length: 64 })
  code!: string;

  /** Copied from the definition at grant time. */
  @Property({ type: 'string', length: 16 })
  type!: NewsletterConsentType;

  /** The snapshot, as rendered (FR-010). */
  @Property({ type: 'json' })
  text!: InlineRichText;

  @Property({ type: 'string', length: 16 })
  language!: string;

  /**
   * The channel whose consents were asked. `null` is unknown: a record older than
   * this column, or an operator's entry that named no channel. The id stays when
   * the channel is deleted, as the text does.
   */
  @Property({ type: 'uuid', fieldName: 'sales_channel_id', nullable: true })
  salesChannelId: string | null = null;

  @Property({ type: 'datetime', fieldName: 'granted_at' })
  grantedAt!: Date;

  @Property({ type: 'string', length: 16 })
  source!: NewsletterConsentSource;

  /** Set by the unsubscribe Command (FR-027). */
  @Property({ type: 'datetime', fieldName: 'withdrawn_at', nullable: true })
  withdrawnAt: Date | null = null;

  @Property({ type: 'datetime', fieldName: 'created_at', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
