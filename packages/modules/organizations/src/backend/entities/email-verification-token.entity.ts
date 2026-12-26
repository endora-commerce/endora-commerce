import { OptionalProps } from '@mikro-orm/core';
import { Entity, Index, PrimaryKey, Property, Unique } from '@mikro-orm/decorators/legacy';
import { CustomerScoped } from '@endora-commerce/platform/tenancy';
import { randomUUID } from 'crypto';

/**
 * Email verification token — one-shot token issued when an account registers,
 * asks for its link again, or gets another address. The raw token is handed to the caller
 * once (in the email body); only the sha256 hash is stored, so leaked DB rows
 * cannot be replayed.
 */
@CustomerScoped()
@Entity({ tableName: 'email_verification_tokens' })
export class EmailVerificationToken {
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
   * raw token and the address (`services/verification-token.ts`). `null` on a
   * token issued before the column existed, which proves no address.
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
