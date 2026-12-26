import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * One-shot password-reset token. Same shape as EmailVerificationToken — sha256
 * hash stored, expires_at + consumed_at one-shot. Issued by the public
 * /auth/password-reset/request endpoint.
 */
@CustomerScoped()
@Entity({ tableName: 'password_reset_tokens' })
export class PasswordResetToken {
  [OptionalProps]?: 'id' | 'createdAt' | 'consumedAt';

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID();

  @Property({ type: 'uuid' })
  @Index()
  customerAccountId!: string;

  @Property({ type: 'string', length: 128 })
  @Unique()
  tokenHash!: string;

  /**
   * What binds the token to the address its link was sent to: a digest of the
   * raw token and the address (`services/reset-token.ts`). `null` on a token
   * issued before the column existed, which proves no address.
   */
  @Property({ type: 'string', length: 64, nullable: true })
  recipientProof?: string | null;

  @Property({ type: 'datetime' })
  @Index()
  expiresAt!: Date;

  @Property({ type: 'datetime', nullable: true })
  consumedAt?: Date | null;

  @Property({ type: 'datetime', onCreate: () => new Date() })
  createdAt: Date = new Date();
}
