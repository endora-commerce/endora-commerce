import { createHash } from 'node:crypto';
import { normalizeEmailAddress } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { WindowCounter, type WindowCounterStore } from './window-counter.js';

/**
 * How often *Send again* may send a verification link: five an hour per account
 * **and** per address, so neither one account whose address keeps changing nor
 * several accounts that held one address in turn can have the store fill a
 * mailbox, and ten a day per address. Five is the number of the password-reset
 * requests of one address. The day counts what the hour admitted, so pressing
 * the button on does not use it up.
 *
 * Answers rather than throws: the route's reply is the same whether or not a
 * message goes out. A count that could not be taken sends nothing.
 */
export const EMAIL_VERIFICATION_RESEND_LIMIT = { max: 5, windowSeconds: 60 * 60 } as const;
export const EMAIL_VERIFICATION_DAILY_LIMIT = { max: 10, windowSeconds: 24 * 60 * 60 } as const;

const KEY_PREFIX = 'organizations:email-verification-resend:v1:';

export class EmailVerificationResendLimit {
  private readonly counter: WindowCounter;

  constructor(options: { readonly redis: WindowCounterStore; readonly log: PlatformLogger; readonly storeDeadlineMs?: number }) {
    this.counter = new WindowCounter({ ...options, label: 'e-mail verification limit' });
  }

  /** Whether one more message may be asked for. Counts against both hourly budgets, a refused request too. */
  async admits(account: { readonly id: string; readonly email: string }): Promise<boolean> {
    const address = createHash('sha256').update(normalizeEmailAddress(account.email)).digest('hex');
    const within = async (key: string, { max, windowSeconds }: { readonly max: number; readonly windowSeconds: number }) => {
      const count = await this.counter.count(KEY_PREFIX + key, windowSeconds, { customerAccountId: account.id });
      return count !== null && count.used <= max;
    };
    const hourly = await Promise.all([
      within(`account:${account.id}`, EMAIL_VERIFICATION_RESEND_LIMIT),
      within(`address:${address}`, EMAIL_VERIFICATION_RESEND_LIMIT),
    ]);
    return hourly.every(Boolean) && within(`address-day:${address}`, EMAIL_VERIFICATION_DAILY_LIMIT);
  }
}
