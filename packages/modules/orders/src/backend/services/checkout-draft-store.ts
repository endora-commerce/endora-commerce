import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { CHECKOUT_DRAFT_TTL_SECONDS, checkoutDraftSchema, type CheckoutDraft } from '@endora-commerce/contracts';

/**
 * Issue #3642 — what the buyer chose at checkout (the note, the delivery and payment methods, the
 * pickup point), kept after a refused placement so that "Try again" reopens checkout as they
 * left it. The storefront writes it on a refusal and drops it once an order is placed; nothing of
 * it travels in a URL. Modelled on `quick_order`'s preview store (issue #809).
 *
 * **One draft per buyer session, scoped to the tenant** (Principle XI). The key names the buyer's
 * Organization, the buyer, and a digest of the session credential the request presented: a second
 * session of the same buyer, a buyer of another Organization, or the same credential presented
 * under another Organization all address a different key. The value records the Organization and
 * the buyer again and a read checks them. The raw credential is never stored or put in a key; the
 * digest is domain-separated, so it is not the hash `auth` stores either.
 *
 * **The TTL is a write's** (one hour). `get` is a plain `GET`: a read neither extends nor consumes
 * the draft, so a reload of checkout shows it again. An expired draft reads as `null`, and that is
 * also how a draft ends for an anonymised buyer: nothing deletes it eagerly.
 *
 * Ephemeral per-session state, not a domain write: nothing is audited or undone, so it does not go
 * through the Command Bus.
 */

const KEY_PREFIX = 'b2b:orders:checkout_draft:';
const SESSION_DIGEST_DOMAIN = 'orders.checkout_draft\u0000';

/** Who a draft belongs to: the authenticated buyer, their Organization and their session. */
export interface CheckoutDraftOwner {
  organizationId: string;
  customerAccountId: string;
  /** The session credential the request presented (the `b2b_session` cookie value). */
  sessionToken: string;
}

interface StoredDraft {
  organizationId: string;
  customerAccountId: string;
  draft: CheckoutDraft;
}

export class CheckoutDraftStore {
  constructor(
    private readonly redis: Redis,
    private readonly ttlSeconds: number = CHECKOUT_DRAFT_TTL_SECONDS,
  ) {}

  static keyFor(owner: CheckoutDraftOwner): string {
    const session = createHash('sha256')
      .update(SESSION_DIGEST_DOMAIN)
      .update(owner.sessionToken)
      .digest('base64url');
    return `${KEY_PREFIX}${owner.organizationId}:${owner.customerAccountId}:${session}`;
  }

  async get(owner: CheckoutDraftOwner): Promise<CheckoutDraft | null> {
    const key = CheckoutDraftStore.keyFor(owner);
    const raw = await this.redis.get(key);
    if (raw === null) return null;
    const stored = parseStored(raw);
    if (!stored) {
      // A shape from another version, or a damaged value: checkout simply opens fresh.
      await this.redis.del(key);
      return null;
    }
    if (stored.organizationId !== owner.organizationId || stored.customerAccountId !== owner.customerAccountId) {
      return null;
    }
    return stored.draft;
  }

  async put(owner: CheckoutDraftOwner, draft: CheckoutDraft): Promise<void> {
    const stored: StoredDraft = {
      organizationId: owner.organizationId,
      customerAccountId: owner.customerAccountId,
      draft,
    };
    await this.redis.set(CheckoutDraftStore.keyFor(owner), JSON.stringify(stored), 'EX', this.ttlSeconds);
  }

  async delete(owner: CheckoutDraftOwner): Promise<void> {
    await this.redis.del(CheckoutDraftStore.keyFor(owner));
  }
}

function parseStored(raw: string): StoredDraft | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { organizationId, customerAccountId, draft } = value as Record<string, unknown>;
  if (typeof organizationId !== 'string' || typeof customerAccountId !== 'string') return null;
  const parsed = checkoutDraftSchema.safeParse(draft);
  return parsed.success ? { organizationId, customerAccountId, draft: parsed.data } : null;
}
