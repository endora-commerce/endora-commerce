/**
 * The port interfaces `customer_accounts` publishes whose signature carries a MikroORM `EntityManager`, and
 * **nothing that exists at runtime** (D-169, D-171). Everything else this module publishes is in
 * `@endora-commerce/contracts`; this one is here for its `EntityManager` parameter, which that package may
 * not name.
 *
 * No entity class leaves by this door, type-only included (D-168).
 */
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CommunicationConsentProofArchiveOutcome,
  CommunicationConsentProofRecord,
} from '@endora-commerce/contracts';

/**
 * Container name: `consentProofArchivePort`. Owner: `customer_accounts`.
 *
 * Issue #3755 — the proof archive of e-mail consents
 * (`specs/215-product-reviews/contracts/consent-proofs.md`), for a module whose own consents end with an
 * erasure: it hands them over in the erasure's transaction, so that either the consents are gone and their
 * proof is kept, or neither. `newsletter` is the consumer, for its subscribers' consents.
 *
 * **It runs on the caller's `EntityManager`** (D-169): `em` is required, and the proofs commit or roll back
 * with the caller's transaction. It writes no audit entry and checks no permission: the caller's Command is
 * the write the audit log records, and it says there what {@link archive} answered.
 *
 * **Owner off:** unreachable. `customer_accounts` declares `activation.nonDeactivatable`, so it never enters
 * an absent state.
 */
export interface ConsentProofArchivePort {
  /**
   * Keeps the proof of each consent, with the address encrypted, until `consentProofDeleteAfter` of its
   * `endedAt` and `lastEmailAt`. The proof's id is the consent's: a consent archived before, by an earlier
   * call or by a concurrent one, is left as it is and counted in `alreadyArchived`.
   *
   * A newsletter consent is kept only with its address. Without a usable encryption key — none configured,
   * or one that cannot be used — none is written: they are counted in `notArchived`, with the reason, and
   * the call never throws for it. An account's consent is kept as the anonymisation keeps it (issue #3020):
   * without the address when no key is configured, and refused with the key's error when the key cannot be
   * used. A record whose `reference` is anything but an order is refused, and nothing of the call is written.
   */
  archive(
    em: EntityManager,
    records: readonly CommunicationConsentProofRecord[],
  ): Promise<CommunicationConsentProofArchiveOutcome>;
  /**
   * Whether {@link archive} would keep a newsletter consent now: a usable encryption key is configured.
   * Reads no row; for telling an operator before an erasure whether a proof will be kept.
   */
  canArchiveNewsletterProofs(): boolean;
}
