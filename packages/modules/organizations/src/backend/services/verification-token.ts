import { createHash, randomBytes } from 'node:crypto';
import { normalizeEmailAddress } from '@endora-commerce/contracts';

/**
 * The raw token of a verification link and what its row stores of it. A link
 * proves that whoever opened it reads the mailbox it was sent to, so the row is
 * bound to that address: `recipientProof` is a digest of the raw token **and**
 * the address. The address cannot be read from it, nor guessed without the raw
 * token, which is stored nowhere: nothing personal outlives the account.
 */
export interface NewVerificationToken {
  /** Goes into the e-mail, once; never stored, logged or audited. */
  readonly rawToken: string;
  readonly tokenHash: string;
  readonly recipientProof: string;
}

export function newVerificationToken(recipientEmail: string): NewVerificationToken {
  const rawToken = randomBytes(32).toString('base64url');
  return { rawToken, tokenHash: verificationTokenHash(rawToken), recipientProof: recipientProofOf(rawToken, recipientEmail) };
}

export function verificationTokenHash(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/** What the row of `rawToken` holds when the link was sent to `email`. */
export function recipientProofOf(rawToken: string, email: string): string {
  return createHash('sha256').update(`${rawToken}\n${normalizeEmailAddress(email)}`, 'utf8').digest('hex');
}
