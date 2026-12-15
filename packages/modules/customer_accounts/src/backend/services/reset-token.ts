import { createHash, randomBytes } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PasswordResetToken } from '../entities/password-reset-token.entity.js';
import { retireResetTokens } from './credential-withdrawal.js';

/** How long a reset link works. */
const TOKEN_TTL_HOURS = 1;

/** The stored form of a raw reset token; the raw value is only ever e-mailed. */
export function hashResetToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/**
 * Retire every earlier unconsumed token of the account and stage a new one on
 * `em`, answering the raw token for the e-mail. The caller flushes, so only the
 * newest link works from the moment the new one is written: an earlier e-mail
 * still sitting in the inbox stops being a way into the account in that same
 * flush. Shared by `PasswordResetService.issueToken` and the
 * `customer_account.password_reset_requested` Command, which runs it on its own
 * transaction.
 */
export async function stageResetToken(em: EntityManager, customerAccountId: string): Promise<string> {
  // command-coverage-ignore: stages the token on the caller's EntityManager and
  // writes nothing itself; the caller's flush is the write — the
  // customer_account.password_reset_requested Command's for an operator's
  // request, PasswordResetService.issueToken's (and its marker) otherwise.
  const rawToken = randomBytes(32).toString('base64url');
  await retireResetTokens(em, customerAccountId);
  const token = em.create(PasswordResetToken, {
    customerAccountId,
    tokenHash: hashResetToken(rawToken),
    expiresAt: new Date(Date.now() + TOKEN_TTL_HOURS * 60 * 60 * 1_000),
  });
  em.persist(token);
  return rawToken;
}
