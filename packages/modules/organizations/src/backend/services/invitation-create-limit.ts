import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { DEFAULT_STORE_DEADLINE_MS, type PlatformLogger } from '@endora-commerce/platform/kernel';

/**
 * The storefront invitation limit: how many invitations one Organization may
 * create in a window, counted in Redis so that every API process of a
 * deployment spends the **same** budget. A count held in process memory gave
 * each process the full budget.
 *
 * ## The count
 *
 * One counter per Organization (`organizations:invitation-create:v1:<id>`),
 * taken by one script that increments it, sets its expiry when the increment
 * created it, and answers the count with the seconds left. One script, so a
 * counter never exists without an expiry whatever happens to the caller in
 * between. The window is fixed and starts at the Organization's first
 * invitation, as the in-process limiter's was; the refusal's `Retry-After` is
 * what is left of it.
 *
 * ## Redis unavailable
 *
 * The invitation is refused — the same `429 RATE_LIMITED` as the limit, with
 * `Retry-After: 5` — and the failure is logged. It is never admitted uncounted.
 * The host's Redis client waits for a lost connection to come back rather than
 * failing a command, so the wait is bounded by the platform's store deadline
 * (`DEFAULT_STORE_DEADLINE_MS`, the one its authentication throttle uses);
 * a command still outstanding then is abandoned and the invitation refused.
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

/**
 * Count one invitation and arm the counter's expiry in the same step.
 * KEYS[1] the counter, ARGV[1] the window in seconds. Answers
 * `{ count, secondsLeft }`. A counter found without an expiry is given one.
 */
const TAKE_SCRIPT = `
local used = redis.call('INCR', KEYS[1])
if used == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local left = redis.call('TTL', KEYS[1])
if left < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  left = tonumber(ARGV[1])
end
return { used, left }
`;

/** The one Redis command the limit uses, as ioredis declares it. */
export interface InvitationCreateLimitStore {
  eval(script: string, numberOfKeys: number, ...keysAndArguments: string[]): Promise<unknown>;
}

export interface InvitationCreateLimitOptions {
  readonly redis: InvitationCreateLimitStore;
  readonly log: PlatformLogger;
  /** How long the count may take before the invitation is refused. */
  readonly storeDeadlineMs?: number;
}

export class InvitationCreateLimit {
  private readonly redis: InvitationCreateLimitStore;
  private readonly log: PlatformLogger;
  private readonly storeDeadlineMs: number;

  constructor(options: InvitationCreateLimitOptions) {
    this.redis = options.redis;
    this.log = options.log;
    this.storeDeadlineMs = options.storeDeadlineMs ?? DEFAULT_STORE_DEADLINE_MS;
  }

  /**
   * Take one invitation from `organizationId`'s budget. Resolves when it was
   * admitted; throws `429 RATE_LIMITED` when the window's budget is spent or
   * the count could not be taken.
   */
  async take(organizationId: string): Promise<void> {
    const answer = await this.count(organizationId);
    if (answer === null) throw refusal(UNAVAILABLE_RETRY_AFTER_SECONDS);
    if (answer.used > INVITATION_CREATE_LIMIT.max) throw refusal(answer.secondsLeft);
  }

  /** The count after this invitation, or `null` when Redis did not give one. */
  private async count(organizationId: string): Promise<{ used: number; secondsLeft: number } | null> {
    const command = this.redis.eval(
      TAKE_SCRIPT,
      1,
      invitationCreateLimitKey(organizationId),
      String(INVITATION_CREATE_LIMIT.windowSeconds),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'deadline'>((resolve) => {
      timer = setTimeout(() => resolve('deadline'), this.storeDeadlineMs);
    });
    let outcome: unknown;
    try {
      outcome = await Promise.race([command, deadline]);
    } catch (error) {
      this.log.error({ err: error, organizationId }, 'invitation limit: the counter store failed');
      return null;
    } finally {
      clearTimeout(timer);
    }
    if (outcome === 'deadline') {
      // The abandoned command must not become an unhandled rejection later.
      command.catch(() => undefined);
      this.log.error(
        { deadlineMs: this.storeDeadlineMs, organizationId },
        'invitation limit: the counter store did not answer in time',
      );
      return null;
    }
    const parsed = parseAnswer(outcome);
    if (parsed === null) {
      this.log.error({ organizationId }, 'invitation limit: the counter store answered something unreadable');
    }
    return parsed;
  }
}

function parseAnswer(raw: unknown): { used: number; secondsLeft: number } | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [used, secondsLeft] = raw.map(Number) as [number, number];
  if (!Number.isInteger(used) || used < 1 || !Number.isFinite(secondsLeft)) return null;
  return { used, secondsLeft };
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
