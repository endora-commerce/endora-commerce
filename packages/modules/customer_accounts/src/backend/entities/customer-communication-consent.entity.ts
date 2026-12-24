import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import type { CommunicationConsentSource, CommunicationConsentWithdrawalSource } from '@endora-commerce/contracts';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One consent of one customer to one kind of e-mail
 * (`specs/215-product-reviews/contracts/communication-consents.md` §4), kept as the proof that it was
 * given and withdrawn. Only the two withdrawal columns are ever updated; a consent given again is a new
 * row. At most one row per account and purpose is not withdrawn (partial unique index).
 *
 * `@CustomerScoped` with no organisation: the consent is the person's, and moves with the account.
 */
@CustomerScoped()
@Entity({ tableName: 'customer_communication_consents' })
export class CustomerCommunicationConsent {
  [OptionalProps]?: 'id' | 'provenanceKind' | 'provenanceId' | 'withdrawnAt' | 'withdrawalSource' | 'createdAt';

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

  /** SHA-256 of `text`, lowercase hexadecimal. */
  @Property({ type: 'string', length: 64, columnType: 'char(64)' })
  textHash!: string;

  @Property({ type: 'datetime', nullable: true })
  withdrawnAt: Date | null = null;

  @Property({ type: 'string', length: 16, nullable: true })
  withdrawalSource: CommunicationConsentWithdrawalSource | null = null;

  @Property({ type: 'datetime' })
  createdAt: Date = new Date();
}
