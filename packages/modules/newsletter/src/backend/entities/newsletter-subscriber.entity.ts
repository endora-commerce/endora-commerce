import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import type { InlineRichText, NewsletterConsentSource, NewsletterConsentType } from '@endora-commerce/contracts';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/** A sign-up waiting for its confirmation link ({@link NewsletterSubscriber.pendingSignup}). */
export interface NewsletterPendingSignup {
  readonly id: string;
  /**
   * What the sign-up asked, applied when its own link is followed: until then
   * the address has said nothing. Absent on an operator's entry, whose consents
   * and tags are recorded at once, and on a sign-up older than this field.
   */
  readonly proposal?: {
    /** Greatest recorded expiry epoch second for this signup; not necessarily the most recently processed email. Absent on legacy proposals. */
    readonly expiresAt?: number;
    /** A matching confirmation has been queued; cleanup waits until its delivery records an expiry. */
    readonly confirmationExpiryPending?: boolean;
    readonly source: NewsletterConsentSource;
    /** The submission time, ISO. */
    readonly grantedAt: string;
    readonly grants: ReadonlyArray<{
      readonly code: string;
      readonly type: NewsletterConsentType;
      readonly text: InlineRichText;
      readonly language: string;
    }>;
    readonly tags: readonly string[];
    readonly customFields: Readonly<Record<string, string | number | boolean | null>>;
    /** The channel whose consents were asked; absent on a sign-up older than this field, and then unknown. */
    readonly salesChannelId?: string | null;
    /** The language of the page, one of the channel's; absent as above. */
    readonly subscriberLanguage?: string | null;
  };
}

/**
 * NewsletterSubscriber — feature 048. Identity is the email (global unique).
 * `status` drives mailability (only `active` + not suppressed is mailable).
 * `customFields` holds operator-defined values keyed by NewsletterCustomField.key.
 */
@CustomerScoped()
@Entity({ tableName: 'newsletter_subscribers' })
export class NewsletterSubscriber {
  [OptionalProps]?:
    | 'status'
    | 'source'
    | 'salesChannelId'
    | 'language'
    | 'customerAccountId'
    | 'organizationId'
    | 'customFields'
    | 'consentAt'
    | 'confirmedAt'
    | 'pendingSignup'
    | 'confirmationSends'
    | 'unsubscribedAt'
    | 'unsubscribeReason'
    | 'deactivatedAt'
    | 'version'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 320 })
  @Unique()
  email!: string;

  @Property({ type: 'string', length: 16 })
  @Index()
  status: 'pending' | 'active' | 'unsubscribed' | 'deactivated' = 'pending';

  @Property({ type: 'string', length: 64, nullable: true })
  source: string | null = null;

  @Property({ type: 'uuid', fieldName: 'sales_channel_id', nullable: true })
  @Index()
  salesChannelId: string | null = null;

  /**
   * The language the subscriber signed up in, by its whole tag: the page's, when
   * the channel has it, or the one an operator named. The latest sign-up wins.
   * `null` is unknown, never a guess: a consent's own language can be that of a
   * text shown because the page's language had none.
   */
  @Property({ type: 'string', length: 16, nullable: true })
  language: string | null = null;

  @Property({ type: 'uuid', fieldName: 'customer_account_id', nullable: true })
  customerAccountId: string | null = null;

  /**
   * The organisation that owns this subscriber — feature 087 Group B, ruling
   * D-187.
   *
   * Derived from {@link customerAccountId}'s account and stamped at the write,
   * never resolved on read: `customerOrganizationColumn` asks the ORM's own
   * metadata whether this property exists, so its presence is what makes
   * `customerFilterCond`'s `allowed-set` arm **grant** on this table rather
   * than refuse it whole. A sales representative assigned to the buyer's
   * organisation sees this subscriber, and their CSV export of it, because
   * this column is here.
   *
   * Nullable, and the constraint is an implication rather than an equivalence:
   * `newsletter_subscribers_organization_attribution_chk` requires an
   * organisation of a row that names an account and says nothing about a row
   * that names none. On this table the ownerless row is the ordinary case
   * rather than the edge — `POST /api/v1/newsletter/subscribe` passes no
   * account at all, so every subscriber who has never signed in is one — and
   * who they belong to is R-6's open question, which a constraint must not
   * answer.
   *
   * It is written together with {@link customerAccountId} at both of this
   * module's two write sites, and there is no third: a sign-up
   * creates the row with an owner or without one, and gives a row to the account
   * that has verified its address; `newsletter_subscriber.link_account` does the
   * latter without a sign-up. Nothing here ever clears the account, so unlike `pwa` there is no
   * de-association direction, and unlike `pwa` the shape the implication
   * leaves open — an ownerless row still carrying an organisation — is not
   * reachable.
   *
   * **Not derived from {@link email}.** This column is globally unique and
   * `customer_accounts` has an e-mail too, so a match is available and is
   * deliberately not taken: it would attribute rows the schema does not link,
   * silently and irreversibly, for whoever signed up with the address their
   * employer later registered. That is R-6 answer (2) guessed rather than
   * decided.
   */
  @Property({ type: 'uuid', fieldName: 'organization_id', nullable: true })
  @Index()
  organizationId: string | null = null;

  @Property({ type: 'json', fieldName: 'custom_fields' })
  customFields: Record<string, string | number | boolean | null> = {};

  @Property({ type: 'datetime', fieldName: 'consent_at', nullable: true })
  consentAt: Date | null = null;

  @Property({ type: 'datetime', fieldName: 'confirmed_at', nullable: true })
  confirmedAt: Date | null = null;

  /**
   * The sign-up that waits for its confirmation link, where the subscriber's own
   * status does not say it: one begun after an unsubscribe, or one entered for an
   * address that is subscribed already. `null` when there is none. The link
   * carries the same id, so a link of an earlier sign-up confirms nothing.
   */
  @Property({ type: 'json', fieldName: 'pending_signup', nullable: true })
  pendingSignup: NewsletterPendingSignup | null = null;

  /** When the address was sent a confirmation e-mail within the last window, as ISO times. */
  @Property({ type: 'json', fieldName: 'confirmation_sends' })
  confirmationSends: string[] = [];

  @Property({ type: 'datetime', fieldName: 'unsubscribed_at', nullable: true })
  unsubscribedAt: Date | null = null;

  @Property({ type: 'text', fieldName: 'unsubscribe_reason', nullable: true })
  unsubscribeReason: string | null = null;

  @Property({ type: 'datetime', fieldName: 'deactivated_at', nullable: true })
  deactivatedAt: Date | null = null;

  @Property({ type: 'integer' })
  version: number = 1;

  @Property({ type: 'datetime', fieldName: 'created_at', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', fieldName: 'updated_at', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
