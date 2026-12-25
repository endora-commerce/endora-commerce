import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { CommunicationConsentSource, CommunicationConsentWithdrawalSource } from '@endora-commerce/contracts';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One consent of one customer to one kind of e-mail
 * (`specs/215-product-reviews/contracts/communication-consents.md` §4), kept as the proof that it was
 * given and withdrawn. Only the two withdrawal columns and `lastEmailAt` are ever updated; a consent given again is a new
 * row. At most one row per account, purpose and sales channel is not withdrawn (partial
 * unique index), and it counts only while the channel's sender still has the name `senderName`.
 *
 * `@CustomerScoped` with no organisation: the consent is the person's, and moves with the account.
 */
@CustomerScoped()
@Entity({ tableName: 'customer_communication_consents' })
export class CustomerCommunicationConsent {
  [OptionalProps]?: 'id' | 'provenanceKind' | 'provenanceId' | 'withdrawnAt' | 'withdrawalSource' | 'lastEmailAt' | 'createdAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  customerAccountId!: string;

  /** `<moduleId>.<snake_case>`, as the module that sends the e-mail declares it. */
  @Property({ type: 'string', length: 96 })
  purposeCode!: string;

  @Property({ type: 'datetime' })
  grantedAt!: Date;

  @Property({ type: 'string', length: 16 })
  source!: CommunicationConsentSource;

  @Property({ type: 'uuid' })
  salesChannelId!: string;

  /** What the consent was given with, such as an order. Set together with its id; opaque here. */
  @Property({ type: 'string', length: 32, nullable: true })
  provenanceKind: string | null = null;

  @Property({ type: 'uuid', nullable: true })
  provenanceId: string | null = null;

  @Property({ type: 'string', length: 35 })
  language!: string;

  /** Exactly the text the customer was shown. */
  @Property({ type: 'text' })
  text!: string;

  /** The sender's full legal name on the channel, as the text named it. */
  @Property({ type: 'string', length: 200 })
  senderName!: string;

  /** Exactly the text shown under the box, which was not part of what was ticked. */
  @Property({ type: 'text' })
  notice!: string;

  /** The privacy policy linked under the box. */
  @Property({ type: 'text' })
  privacyPolicyUrl!: string;

  /** SHA-256 of `text`, `notice` and `privacyPolicyUrl` (`consentWordingHash`), lowercase hexadecimal. */
  @Property({ type: 'string', length: 64, columnType: 'char(64)' })
  textHash!: string;

  @Property({ type: 'datetime', nullable: true })
  withdrawnAt: Date | null = null;

  @Property({ type: 'string', length: 16, nullable: true })
  withdrawalSource: CommunicationConsentWithdrawalSource | null = null;

  /** When the last e-mail went out under this consent; `null` while none has. */
  @Property({ type: 'datetime', nullable: true })
  lastEmailAt: Date | null = null;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();
}
