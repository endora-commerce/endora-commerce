import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { GlobalEntity } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * AdminUser — a Supplier employee with platform-side access. Distinct entity
 * from CustomerAccount (FR-040 — different login surface, different sessions,
 * own permission matrix via AdminRole).
 */
@GlobalEntity()
@Entity({ tableName: 'admin_users' })
export class AdminUser {
  [OptionalProps]?:
    | 'id'
    | 'createdAt'
    | 'updatedAt'
    | 'status'
    | 'adminRoleId'
    | 'twoFactorConfirmedAt'
    | 'lastLoginAt'
    | 'deletedAt'
    | 'preferredLanguage'
    | 'avatarAssetId'
    | 'bio';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'string', length: 320 })
  @Unique()
  email!: string;

  @Property({ type: 'string', length: 512 })
  passwordHash!: string;

  @Property({ type: 'string', length: 120 })
  firstName!: string;

  @Property({ type: 'string', length: 120 })
  lastName!: string;

  @Property({ type: 'uuid', nullable: true })
  @Index()
  adminRoleId?: string | null;

  @Property({ type: 'string', length: 16 })
  @Index()
  status: 'active' | 'inactive' = 'active';

  /**
   * Never written, and since 2026-08-28 never **read** either.
   *
   * This table has no writer for it at all, not even a broken one, so the
   * published `twoFactorEnabled` derived from it was a provably constant
   * `false`: `/admin-users` reported no second factor for an administrator who
   * had enrolled an hour earlier. That field is now the live `mfa` enrolment,
   * read through `mfaEnrolmentStatePort`, and nothing in the tree reads this
   * column.
   *
   * It is dead schema kept for one more step: dropping it is a migration on
   * this module's table and is deliberately not folded into the repair of the
   * five derivation sites. Do not read it — the honest answer is `mfa`'s.
   */
  @Property({ type: 'datetime', nullable: true })
  twoFactorConfirmedAt?: Date | null;

  @Property({ type: 'datetime', nullable: true })
  lastLoginAt?: Date | null;

  /**
   * Admin UI preferred language — feature 019. NULL means "no preference
   * saved", which the resolver treats as the platform default (English).
   * The value is a translation language (`TranslationLanguageSchema`, spec
   * 206): English, Polish or any language enabled on the Languages screen —
   * `PATCH /api/v1/admin/me/preferred-language` refuses one that is not
   * enabled with `TRANSLATION_LANGUAGE_DISABLED`. The validation lives at the
   * route boundary, not at the column level. A message composed for this
   * administrator outside a request — a reminder, an alert, an operator
   * e-mail — is written in it through `messageLanguageOf`, which reads a
   * language disabled since it was saved as English (issue #2457).
   */
  @Property({ type: 'string', length: 12, nullable: true })
  preferredLanguage?: string | null;

  /** Feature 171 (US6) — the author avatar, a library asset id; no foreign key (see the migration). */
  @Property({ type: 'uuid', fieldName: 'avatar_asset_id', nullable: true })
  avatarAssetId?: string | null;

  /** Feature 171 (US6) — the author biography per language. */
  @Property({ type: 'json', nullable: true })
  bio?: Record<string, string> | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();

  @Property({ type: 'datetime', onUpdate: () => new Date() })
  updatedAt: Date = new Date();

  @Property({ type: 'datetime', nullable: true })
  deletedAt?: Date | null;
}
