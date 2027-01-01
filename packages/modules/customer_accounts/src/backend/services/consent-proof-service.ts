import type { EntityManager } from '@mikro-orm/postgresql';
import {
  COMMUNICATION_CONSENT_PROOF_LOOKUP_LIMIT,
  ERROR_CODES,
  normalizeEmailAddress,
  type CommunicationConsentProof,
  type CommunicationConsentProofLookupBody,
  type CommunicationConsentProofLookupResult,
  type CommunicationConsentProofSearchOptions,
  type OrderReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { orgConstraintFor } from '@endora-commerce/platform/tenancy';
import {
  makeExpireConsentProofCommand,
  makeRecordConsentProofLookupCommand,
} from '../commands/consent-proof.commands.js';
import { CustomerCommunicationConsentProof } from '../entities/customer-communication-consent-proof.entity.js';
import type { ConsentProofAddressCodec } from './consent-proof-address-codec.js';
import { anyRowExists, type ProbeExecutor } from './scheduled-work-probe.js';

/** Rows decrypted between two questions to the database, each of which lets other requests run. */
const ADDRESS_BATCH = 1_000;
const EXPIRY_BATCH = 500;

export interface ConsentProofServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: () => Pick<CommandBus, 'run'>;
  /** The addresses' codec, or `null` without a configured key. Throws on a key that cannot be used. */
  readonly codec: () => ConsentProofAddressCodec | null;
  /** `null` while `orders` is not present. */
  readonly orders: () => Pick<OrderReadPort, 'findIdsByBusinessId'> | null;
  /** The shop's name for either kind; the purpose's label is used for an account's proof only. */
  readonly namesOf: (
    proof: { readonly purposeCode: string; readonly salesChannelId: string },
    language: string,
  ) => Promise<{ shopName: string | null; label: string | null }>;
  readonly expiry?: ErasureGrant | undefined;
}

interface Found {
  readonly proofs: CustomerCommunicationConsentProof[];
  readonly truncated: boolean;
  readonly unreadable: number;
  readonly withoutAddress: number;
  readonly orderIds?: readonly string[];
}

/**
 * The proof archive (`specs/215-product-reviews/contracts/consent-proofs.md` §4, §6): one search with a
 * reason, and the deletion of the proofs whose time has passed. There is no list and no export.
 */
export class ConsentProofService {
  constructor(private readonly deps: ConsentProofServiceDeps) {}

  /** A search by address decrypts the whole archive, so a process runs one at a time. */
  private addressSearchRunning = false;

  searchOptions(): CommunicationConsentProofSearchOptions {
    this.assertReach();
    return { byAddress: this.deps.codec() !== null, byOrder: this.deps.orders() !== null };
  }

  /** Searches, records the search, and only then answers: a search that cannot be recorded tells nothing. */
  async lookup(
    query: CommunicationConsentProofLookupBody,
    language: string,
  ): Promise<CommunicationConsentProofLookupResult> {
    this.assertReach();
    const found =
      query.by === 'address' ? await this.byAddress(query.address) : await this.byOrder(query.orderNumber);
    await this.deps.commandBus().run(
      makeRecordConsentProofLookupCommand({
        reason: query.reason,
        searchedBy: query.by,
        ...(found.orderIds === undefined ? {} : { orderIds: found.orderIds }),
        proofIds: found.proofs.map((proof) => proof.id),
        counts: {
          account: found.proofs.filter((proof) => proof.kind === 'account').length,
          newsletter: found.proofs.filter((proof) => proof.kind === 'newsletter').length,
        },
        truncated: found.truncated,
        unreadable: found.unreadable,
      }),
    );
    return {
      proofs: await Promise.all(found.proofs.map((proof) => this.toView(proof, language))),
      truncated: found.truncated,
      unreadable: found.unreadable,
      withoutAddress: found.withoutAddress,
    };
  }

  /** Whether any proof is due, asked outside a tenant scope: yes or no and nothing else. */
  async hasDue(now: Date): Promise<boolean> {
    return anyRowExists(this.deps.emFactory() as unknown as ProbeExecutor, [
      { from: 'from "customer_communication_consent_proofs" where "delete_after" <= ?', params: [now] },
    ]);
  }

  /** Deletes every proof that is due, each by its own Command. One that fails stays due and fails the run at its end. */
  async deleteDue(now: Date): Promise<number> {
    let deleted = 0;
    let afterId: string | null = null;
    const failures: unknown[] = [];
    for (;;) {
      const due: readonly { id: string }[] = await this.deps.emFactory().find(
        CustomerCommunicationConsentProof,
        { deleteAfter: { $lte: now }, ...(afterId === null ? {} : { id: { $gt: afterId } }) },
        { fields: ['id'], orderBy: { id: 'asc' }, limit: EXPIRY_BATCH },
      );
      for (const { id } of due) {
        try {
          const command = makeExpireConsentProofCommand({ proofId: id, now, erasure: this.deps.expiry });
          if (await this.deps.commandBus().run(command)) deleted += 1;
        } catch (error) {
          rethrowIfModuleDisabled(error);
          failures.push(error);
        }
        afterId = id;
      }
      if (due.length < EXPIRY_BATCH) break;
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `${failures.length} consent proof(s) could not be deleted; ${deleted} were.`);
    }
    return deleted;
  }

  /**
   * A proof belongs to no Organization, so it is in the reach of nobody limited to some of them, whatever
   * permission they hold.
   */
  private assertReach(): void {
    if (orgConstraintFor().kind === 'all') return;
    throw new HttpError(
      403,
      ERROR_CODES.COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED,
      'Proofs of consents can be looked up only by an administrator who sees every customer.',
    );
  }

  /** Every kept address is decrypted and compared: neither it nor anything derived from it can be searched for. */
  private async byAddress(typed: string): Promise<Found> {
    if (this.addressSearchRunning) {
      throw new HttpError(
        429,
        ERROR_CODES.COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY,
        'Another search by address is running. Try again in a moment.',
      );
    }
    this.addressSearchRunning = true;
    try {
      return await this.searchAddresses(typed);
    } finally {
      this.addressSearchRunning = false;
    }
  }

  private async searchAddresses(typed: string): Promise<Found> {
    const codec = this.deps.codec();
    if (codec === null) {
      throw new HttpError(
        422,
        ERROR_CODES.COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE,
        'No encryption key is configured, so proofs are found by their order only.',
      );
    }
    const wanted = normalizeEmailAddress(typed);
    const em = this.deps.emFactory();
    const ids: string[] = [];
    let unreadable = 0;
    let afterId: string | null = null;
    for (;;) {
      const batch: ReadonlyArray<Pick<CustomerCommunicationConsentProof, 'id' | 'addressEnvelope'>> = await em.find(
        CustomerCommunicationConsentProof,
        { addressEnvelope: { $ne: null }, ...(afterId === null ? {} : { id: { $gt: afterId } }) },
        { fields: ['id', 'addressEnvelope'], orderBy: { id: 'asc' }, limit: ADDRESS_BATCH, disableIdentityMap: true },
      );
      for (const { id, addressEnvelope } of batch) {
        const address = codec.open(addressEnvelope, id);
        if (address === null) unreadable += 1;
        else if (address === wanted) ids.push(id);
        afterId = id;
      }
      if (batch.length < ADDRESS_BATCH) break;
    }
    const withoutAddress = await em.count(CustomerCommunicationConsentProof, { addressEnvelope: null });
    return { ...(await this.latest({ id: { $in: ids } })), unreadable, withoutAddress };
  }

  private async byOrder(typed: string): Promise<Found> {
    const orders = this.deps.orders();
    if (orders === null) {
      throw new HttpError(
        422,
        ERROR_CODES.COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE,
        'Orders are not available on this instance, so proofs cannot be found by an order number.',
      );
    }
    const orderIds = await orders.findIdsByBusinessId(typed);
    // Issue #3755 — an order leads to the consents given with it, which are an account's.
    const found = await this.latest({ kind: 'account', provenanceKind: 'order', provenanceId: { $in: orderIds } });
    return { ...found, orderIds, unreadable: 0, withoutAddress: 0 };
  }

  private async latest(
    where: { id: { $in: string[] } } | { kind: 'account'; provenanceKind: string; provenanceId: { $in: string[] } },
  ): Promise<Pick<Found, 'proofs' | 'truncated'>> {
    const rows = await this.deps.emFactory().find(CustomerCommunicationConsentProof, where, {
      orderBy: { endedAt: 'desc', id: 'asc' },
      limit: COMMUNICATION_CONSENT_PROOF_LOOKUP_LIMIT + 1,
    });
    return {
      proofs: rows.slice(0, COMMUNICATION_CONSENT_PROOF_LOOKUP_LIMIT),
      truncated: rows.length > COMMUNICATION_CONSENT_PROOF_LOOKUP_LIMIT,
    };
  }

  private async toView(proof: CustomerCommunicationConsentProof, language: string): Promise<CommunicationConsentProof> {
    const named =
      proof.salesChannelId != null
        ? await this.deps.namesOf({ purposeCode: proof.purposeCode, salesChannelId: proof.salesChannelId }, language)
        : { shopName: null, label: null };
    // The shop is named for either kind; a newsletter consent's code names no purpose of the register.
    const names = { shopName: named.shopName, label: proof.kind === 'account' ? named.label : null };
    return {
      id: proof.id,
      kind: proof.kind,
      purposeCode: proof.purposeCode,
      consentType: (proof.consentType ?? null) as CommunicationConsentProof['consentType'],
      ...names,
      grantedAt: proof.grantedAt.toISOString(),
      confirmedAt: proof.confirmedAt?.toISOString() ?? null,
      source: proof.source,
      salesChannelId: proof.salesChannelId ?? null,
      language: proof.language,
      text: proof.text,
      textRich: proof.textRich ?? null,
      notice: proof.notice ?? null,
      senderName: proof.senderName ?? null,
      privacyPolicyUrl: proof.privacyPolicyUrl ?? null,
      lastEmailAt: proof.lastEmailAt?.toISOString() ?? null,
      endedAt: proof.endedAt.toISOString(),
      ending: proof.ending,
      provenanceKind: proof.provenanceKind ?? null,
      provenanceId: proof.provenanceId ?? null,
      archivedAt: proof.archivedAt.toISOString(),
      deleteAfter: proof.deleteAfter.toISOString(),
      addressKept: proof.addressEnvelope !== null && proof.addressEnvelope !== undefined,
    };
  }
}
