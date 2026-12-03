import { OptionalProps } from '@mikro-orm/core';
import { Entity, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import type { NewsletterConsentTexts, NewsletterConsentType } from '@endora-commerce/contracts';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * NewsletterConsentDefinition — feature 196 (`specs/196-newsletter-consents/`
 * data-model §1). An operator-managed consent the signup surfaces render and
 * the subscribe path checks: its code, its type, its text per language, and
 * whether it is required.
 *
 * Platform configuration, so `@GlobalEntity`. Its channels are not a column:
 * they live in `sales_channel_newsletter_consent_definitions`, which only the
 * platform's membership accessor reads and writes (Principle XII); no row
 * there means every channel.
 */
@GlobalEntity()
@Entity({ tableName: 'newsletter_consent_definitions' })
export class NewsletterConsentDefinition {
  [OptionalProps]?:
    | 'required'
    | 'active'
    | 'reviewedAt'
    | 'firstGrantedAt'
    | 'version'
    | 'createdAt'
    | 'updatedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  /** Immutable after create; tag-code rules (FR-001). */
  @Property({ type: 'string', length: 64 })
  @Unique({ name: 'newsletter_consent_definitions_code_unique' })
  code!: string;

  @Property({ type: 'string', length: 16 })
  type!: NewsletterConsentType;

  /** `{ "<language code>": InlineRichText }`, normalised on save. */
  @Property({ type: 'json' })
  texts!: NewsletterConsentTexts;

  @Property({ type: 'boolean' })
  required: boolean = false;

  @Property({ type: 'boolean' })
  active: boolean = true;

  /** Dense 0..n-1. */
  @Property({ type: 'integer' })
  position!: number;

  /** `null` while the seeded default text has not been saved by an operator (FR-006). */
  @Property({ type: 'datetime', fieldName: 'reviewed_at', nullable: true })
  reviewedAt: Date | null = null;

  /** Stamped once by the first subscribe that grants it; a granted definition is never deleted (FR-002). */
  @Property({ type: 'datetime', fieldName: 'first_granted_at', nullable: true })
  firstGrantedAt: Date | null = null;

  @Property({ type: 'integer' })
  version: number = 1;

  @Property({ type: 'datetime', fieldName: 'created_at', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', fieldName: 'updated_at', onUpdate: () => new Date() })
  updatedAt: Date = new Date();
}
