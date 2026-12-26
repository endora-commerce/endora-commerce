import { createHash, randomBytes } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { normalizeEmailAddress } from '@endora-commerce/contracts';
import { PasswordResetToken } from '../entities/password-reset-token.entity.js';
import { retireResetTokens } from './credential-withdrawal.js';

/** How long a reset link works. */
const TOKEN_TTL_HOURS = 1;

/** The stored form of a raw reset token; the raw value is only ever e-mailed. */
export function hashResetToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/**
 * What the row of `rawToken` holds when the link was sent to `email`. The
 * address cannot be read from it, nor guessed without the raw token, which is
 * stored nowhere.
 */
export function resetRecipientProof(rawToken: string, email: string): string {
  return createHash('sha256').update(`${rawToken}\n${normalizeEmailAddress(email)}`, 'utf8').digest('hex');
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
export async function stageResetToken(
  em: EntityManager,
  account: { readonly id: string; readonly email: string },
): Promise<string> {
  // command-coverage-ignore: stages the token on the caller's EntityManager and
  // writes nothing itself; the caller's flush is the write — the
  // customer_account.password_reset_requested Command's for an operator's
  // request, PasswordResetService.issueToken's (and its marker) otherwise.
  const rawToken = randomBytes(32).toString('base64url');
  await retireResetTokens(em, account.id);
  const token = em.create(PasswordResetToken, {
    customerAccountId: account.id,
    tokenHash: hashResetToken(rawToken),
    recipientProof: resetRecipientProof(rawToken, account.email),
    expiresAt: new Date(Date.now() + TOKEN_TTL_HOURS * 60 * 60 * 1_000),
  });
  em.persist(token);
  return rawToken;
}
