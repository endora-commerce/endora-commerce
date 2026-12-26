import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { WindowCounter, type WindowCounterStore } from './window-counter.js';

/**
 * The storefront invitation limit: how many invitations one Organization may
 * create in a window, counted in Redis ({@link WindowCounter}) so that every
 * API process of a deployment spends the **same** budget. A count held in
 * process memory gave each process the full budget. The refusal's `Retry-After`
 * is what is left of the window.
 *
 * ## Redis unavailable
 *
 * The invitation is refused — the same `429 RATE_LIMITED` as the limit, with
 * `Retry-After: 5` — and the failure is logged. It is never admitted uncounted.
 */

/**
 * Invitations one Organization may create on the storefront per hour. Thirty
 * lets an administrator onboard a team in one sitting, and caps how many
 * e-mails one Organization can have the store send to arbitrary addresses.
 */
export const INVITATION_CREATE_LIMIT = { max: 30, windowSeconds: 60 * 60 } as const;

const KEY_PREFIX = 'organizations:invitation-create:v1:';

/** What a refusal while Redis is away tells the client to wait, as the platform's throttle does. */
const UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

/**
 * The bucket an invitation counts against: the inviting Organization, so one
 * Organization's invitations never spend another's budget and its several
 * administrators share one.
 */
export function invitationCreateLimitKey(organizationId: string): string {
  return `${KEY_PREFIX}${organizationId}`;
}

export type InvitationCreateLimitStore = WindowCounterStore;

export interface InvitationCreateLimitOptions {
  readonly redis: InvitationCreateLimitStore;
  readonly log: PlatformLogger;
  /** How long the count may take before the invitation is refused. */
  readonly storeDeadlineMs?: number;
}

export class InvitationCreateLimit {
  private readonly counter: WindowCounter;

  constructor(options: InvitationCreateLimitOptions) {
    this.counter = new WindowCounter({ ...options, label: 'invitation limit' });
  }

  /**
   * Take one invitation from `organizationId`'s budget. Resolves when it was
   * admitted; throws `429 RATE_LIMITED` when the window's budget is spent or
   * the count could not be taken.
   */
  async take(organizationId: string): Promise<void> {
    const answer = await this.counter.count(invitationCreateLimitKey(organizationId), INVITATION_CREATE_LIMIT.windowSeconds, {
      organizationId,
    });
    if (answer === null) throw refusal(UNAVAILABLE_RETRY_AFTER_SECONDS);
    if (answer.used > INVITATION_CREATE_LIMIT.max) throw refusal(answer.secondsLeft);
  }
}

function refusal(retryAfterSeconds: number): HttpError {
  return new HttpError(
    429,
    ERROR_CODES.RATE_LIMITED,
    'Too many invitations from this organization. Try again later.',
    undefined,
    { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  );
}
