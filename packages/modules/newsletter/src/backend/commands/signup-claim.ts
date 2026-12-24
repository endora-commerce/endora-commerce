import { randomUUID } from 'node:crypto';
import type { NewsletterPendingSignup, NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';

/** An account that signed up with an address it has not shown to be its own, and what it was answered. */
export type Claimant = Omit<NonNullable<NewsletterPendingSignup['account']>, 'byLink'>;

/** The sign-up that waits, with the account noted on it. Its link links the account only if it was sent for it. */
export function withClaim(subscriber: NewsletterSubscriber, claimant: Claimant): NewsletterPendingSignup {
  const waiting = subscriber.pendingSignup;
  const byLink = waiting?.account?.id === claimant.id && waiting.account.byLink;
  return { id: randomUUID(), ...waiting, account: { ...claimant, byLink } };
}

/** The account noted before, for a sign-up that is not its own. */
export function claimOf(subscriber: NewsletterSubscriber): Pick<NewsletterPendingSignup, 'account'> {
  const account = subscriber.pendingSignup?.account;
  return account ? { account: { ...account, byLink: false } } : {};
}

/**
 * What is left of the waiting sign-up when it ends: the noted account alone, so
 * what that account sees does not change with a subscriber that is not its own.
 */
export function keptClaim(subscriber: NewsletterSubscriber, claimant: Claimant | null = null): NewsletterPendingSignup | null {
  const kept = claimant ? { account: { ...claimant, byLink: false } } : claimOf(subscriber);
  if (!kept.account || kept.account.id === subscriber.customerAccountId) return null;
  return { id: randomUUID(), ...kept };
}
