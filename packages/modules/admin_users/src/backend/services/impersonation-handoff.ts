import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import {
  ERROR_CODES,
  IMPERSONATION_HANDOFF_TTL_SECONDS,
  IMPERSONATION_STOREFRONT_COMPLETE_PATH,
  type AuthSessionPort,
  type ImpersonationStorefrontHandoff,
  type PermissionReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { AdminProductVisibilityRestriction } from './impersonation-service.js';

/**
 * Issue #3912 — the hand-off that carries a support session to the storefront.
 *
 * `POST …/impersonate` sets the session's `b2b_session` cookie on the API's host.
 * When the storefront is served from another host it never sees that cookie, so
 * the start also issues a single-use code here and answers a link to
 * `<storefront>/auth/impersonation/complete?code=…`. The storefront redeems the
 * code server-to-server (`POST /api/v1/auth/impersonation/exchange`) and sets the
 * same session's cookie on its own host — the pattern of the federated sign-in
 * (issue #1279). One session, two cookies: ending it from either side ends it.
 *
 * - **Single use.** The entry is taken with `GETDEL` before anything is checked,
 *   so a refused attempt uses it up as well.
 * - **Short-lived.** Redis expires it after `IMPERSONATION_HANDOFF_TTL_SECONDS`;
 *   the entry also carries its deadline, checked on redemption.
 * - **Bound** to the administrator, the customer and the sales channel the start
 *   was made on: redeemed only on that channel's storefront, only while the
 *   administrator still holds `customers:impersonate` and is not restricted in
 *   product visibility, and only while the session it names is still that
 *   administrator's support session for that customer.
 * - **Stored hashed.** The key is the code's SHA-256; the session's cookie value
 *   is sealed with a key derived from the code, so the store alone cannot
 *   produce it.
 * - **Never logged.** Only the first eight hex digits of the code's digest are.
 *
 * The link's origin is configuration only — `sales_channels.storefront_url`,
 * else `STOREFRONT_BASE_URL` — never anything the request carries.
 */

/** The Redis commands this uses — a structural slice of the host's client. */
export interface ImpersonationHandoffStore {
  set(key: string, value: string, expiryMode: 'EX', seconds: number): Promise<unknown>;
  getdel(key: string): Promise<string | null>;
}

export interface ImpersonationHandoffDeps {
  store: ImpersonationHandoffStore;
  /** The storefront origin of a sales channel (`createStorefrontAddressResolver`). */
  storefrontOriginFor: (salesChannelId: string | null) => Promise<string>;
  sessions: Pick<AuthSessionPort, 'loadSession'>;
  permissions: Pick<PermissionReadPort, 'listPermissions'>;
  restriction: AdminProductVisibilityRestriction;
  log: Pick<PlatformLogger, 'warn' | 'info'>;
  /** Milliseconds since the epoch; a test seam. */
  now?: () => number;
}

export interface ImpersonationHandoffIssueInput {
  adminUserId: string;
  customerAccountId: string;
  sessionId: string;
  /** The support session's cookie value. Sealed, never stored readable. */
  cookieValue: string;
  salesChannelId: string | null;
}

interface StoredHandoff {
  adminUserId: string;
  customerAccountId: string;
  sessionId: string;
  salesChannelId: string | null;
  /** Milliseconds since the epoch. */
  redeemableUntil: number;
  /** base64url(iv ‖ tag ‖ ciphertext) of the cookie value. */
  sealed: string;
}

const KEY_PREFIX = 'admin_users:impersonation:handoff:';
const IMPERSONATE_PERMISSION = 'customers:impersonate';
const SEAL_INFO = 'endora admin_users impersonation hand-off';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function sealKey(code: string): Buffer {
  return Buffer.from(hkdfSync('sha256', code, '', SEAL_INFO, 32));
}

function seal(code: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealKey(code), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

function unseal(code: string, sealed: string): string | null {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', sealKey(code), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export class ImpersonationHandoffService {
  private readonly now: () => number;

  constructor(private readonly deps: ImpersonationHandoffDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Store a hand-off for a support session just started and answer its link. */
  async issue(input: ImpersonationHandoffIssueInput): Promise<ImpersonationStorefrontHandoff> {
    const code = randomBytes(32).toString('base64url');
    const redeemableUntil = this.now() + IMPERSONATION_HANDOFF_TTL_SECONDS * 1000;
    const stored: StoredHandoff = {
      adminUserId: input.adminUserId,
      customerAccountId: input.customerAccountId,
      sessionId: input.sessionId,
      salesChannelId: input.salesChannelId,
      redeemableUntil,
      sealed: seal(code, input.cookieValue),
    };
    await this.deps.store.set(
      KEY_PREFIX + sha256Hex(code),
      JSON.stringify(stored),
      'EX',
      IMPERSONATION_HANDOFF_TTL_SECONDS,
    );
    const origin = (await this.deps.storefrontOriginFor(input.salesChannelId)).replace(/\/+$/, '');
    return {
      // `customer` names whom the link is for (an opaque id): the storefront
      // reuses a support session it already holds only when it is this one's.
      url: `${origin}${IMPERSONATION_STOREFRONT_COMPLETE_PATH}?code=${code}&customer=${encodeURIComponent(input.customerAccountId)}`,
      expiresAt: new Date(redeemableUntil),
    };
  }

  /**
   * Redeem a code on the storefront of `salesChannelId` (the exchange request's
   * resolved channel). Answers the support session's cookie value, or throws
   * `400 IMPERSONATION_HANDOFF_INVALID` whichever check refused — which one is
   * logged, never answered.
   */
  async redeem(input: { code: string; salesChannelId: string | null }): Promise<{ cookieValue: string; expiresAt: Date }> {
    const codeDigest = sha256Hex(input.code);
    const codeDigestPrefix = codeDigest.slice(0, 8);
    const raw = await this.deps.store.getdel(KEY_PREFIX + codeDigest);
    const stored = raw ? (JSON.parse(raw) as StoredHandoff) : null;
    const refuse = (reason: string): never => {
      this.deps.log.warn(
        {
          outcome: 'refused',
          reason,
          codeDigestPrefix,
          adminUserId: stored?.adminUserId ?? null,
          salesChannelId: input.salesChannelId,
        },
        'impersonation hand-off refused',
      );
      throw new HttpError(
        400,
        ERROR_CODES.IMPERSONATION_HANDOFF_INVALID,
        'This support session link has expired or was already used.',
      );
    };

    if (!stored || stored.redeemableUntil < this.now()) return refuse('unknown_expired_or_used');
    if (stored.salesChannelId !== input.salesChannelId) return refuse('sales_channel_mismatch');
    const permissions = await this.deps.permissions.listPermissions(stored.adminUserId);
    if (!permissions.includes('*') && !permissions.includes(IMPERSONATE_PERMISSION)) {
      return refuse('administrator_not_permitted');
    }
    if (await this.deps.restriction.isRestricted(stored.adminUserId)) {
      return refuse('administrator_restricted');
    }
    const cookieValue = unseal(input.code, stored.sealed);
    if (cookieValue === null) return refuse('unknown_expired_or_used');
    const resolved = await this.deps.sessions.loadSession(cookieValue);
    if (
      !resolved ||
      resolved.kind !== 'impersonation' ||
      resolved.session.id !== stored.sessionId ||
      resolved.session.impersonatorAdminUserId !== stored.adminUserId ||
      resolved.session.customerAccountId !== stored.customerAccountId
    ) {
      return refuse('session_ended');
    }
    this.deps.log.info(
      {
        outcome: 'redeemed',
        codeDigestPrefix,
        adminUserId: stored.adminUserId,
        impersonatedCustomerAccountId: stored.customerAccountId,
        salesChannelId: stored.salesChannelId,
      },
      'impersonation hand-off redeemed',
    );
    return { cookieValue, expiresAt: resolved.session.expiresAt };
  }
}
