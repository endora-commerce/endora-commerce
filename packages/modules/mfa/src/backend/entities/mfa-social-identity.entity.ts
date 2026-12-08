import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * Link between a platform account and an external provider identity
 * (Google / Microsoft) — feature 042. A customer sign-in resolves by
 * (`provider`, `providerSubject`): the `sub` claim is the stable provider-side
 * id, and the e-mail address is only recorded. Uniqueness constraints
 * (declared in migration 067):
 *   - (provider, provider_subject): one platform account per IdP identity;
 *   - (subject_type, subject_id, provider): one link per provider per account.
 */
@GlobalEntity()
@Entity({ tableName: 'mfa_social_identities' })
export class MfaSocialIdentity {
  [OptionalProps]?: 'id' | 'lastUsedAt' | 'linkedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  // merge-participation: no-host-reference — names a customer or an admin account, never an Organization or a Project
  @Property({ type: 'string', length: 16 })
  subjectType!: string;

  @Property({ type: 'uuid' })
  subjectId!: string;

  /** `'google'` | `'microsoft'`. */
  @Property({ type: 'string', length: 16 })
  provider!: string;

  /** The IdP `sub` claim — stable provider-side identifier. */
  @Property({ type: 'string', length: 255 })
  providerSubject!: string;

  /** The e-mail address the provider reported at the last link or sign-in. */
  @Property({ type: 'string', length: 320 })
  @Index()
  email!: string;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  linkedAt: Date = new Date();

  @Property({ type: 'datetime', nullable: true })
  lastUsedAt?: Date | null;
}
