import {
  organizationCompanyTaxId,
  type AddressReadPort,
  type AddressRecord,
  type AddressSnapshot,
  type AdminQuoteRequestPartyCandidatesResponse,
  type CustomerAccountReadPort,
  type LinkedPayer,
  type OrganizationDetailsPort,
  type OrganizationRecord,
} from '@endora-commerce/contracts';
import { contactParty } from './party-projection.js';
import { payerCandidates, type PayerCandidate } from './payer-candidates.js';
import { recipientEligibility, type RecipientEligibility } from './recipient-eligibility.js';

/**
 * The parties a quote may have — `specs/194-quote-request-parties/` T020 (research R-02, R-05,
 * contracts/admin-api.md §2, PQ-3 = A).
 *
 * It reads the branch, the root of its tree (the first segment of the branch's path), the
 * branch's usable payer links, each candidate's address (FR-006) and the member accounts of the
 * branch and the root, and hands them to the pure rules ({@link payerCandidates},
 * {@link recipientEligibility}). Every read runs under a system scope: the root, a linked payer
 * and the root's accounts may lie outside the operator's scope (PQ-3 = A), and only the
 * contract's fields leave this service — no `organizations` or `customer_accounts` route is
 * widened.
 */
export interface PartyCandidatesDeps {
  readonly organizations: Pick<OrganizationDetailsPort, 'findById' | 'findByIds'>;
  /**
   * The branch's usable payer links (`relatedPayerLinkReadPort.linkedPayers`); the composition
   * answers `[]` when `related_payers` is not present (FR-014).
   */
  readonly linkedPayers: (
    buyerOrganizationId: string,
    opts: { salesChannelId: string | null; at: Date },
  ) => Promise<readonly LinkedPayer[]>;
  readonly addresses: Pick<AddressReadPort, 'findByIds' | 'findDefault'>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'listByOrganization' | 'findById'>;
  /** `withSystemScope` in the composition. */
  readonly systemScope: <T>(reason: string, fn: () => Promise<T>) => Promise<T>;
  readonly now: () => Date;
}

/** The root of an Organization's tree: the first segment of its path, else the Organization itself. */
export function rootIdOf(organization: Pick<OrganizationRecord, 'id' | 'path'>): string {
  const first = organization.path.split('/').find((segment) => segment !== '');
  return first ?? organization.id;
}

/** What the rules need about a branch's parties, for the create paths, the share and the change. */
export interface ResolvedParties {
  readonly branch: OrganizationRecord;
  readonly rootId: string;
  readonly candidates: PayerCandidate[];
  readonly preset: string | null;
}

/** {@link PartyCandidatesService.contactFacts}' answer. */
export interface ContactFacts {
  readonly eligibility: RecipientEligibility;
  /** `branch`: an account of the branch; `head_office`: of the root; `none`: neither, or unknown. */
  readonly relation: 'branch' | 'head_office' | 'none';
}

export interface PartyCandidatesQuery {
  readonly organizationId: string;
  readonly salesChannelId?: string | null;
  /** The quote's stored payer, when the change dialog asks (`quoteRequestId` given). */
  readonly storedPayerId?: string | null;
  /** The quote's current contact, when the change dialog asks (`quoteRequestId` given). */
  readonly currentContactId?: string;
}

const SCOPE_REASON = 'quote_requests: the parties of a quote request (194 PQ-3)';

function displayName(organization: Pick<OrganizationRecord, 'name' | 'legalName'>): string {
  return organization.legalName || organization.name;
}

function snapshotOf(address: AddressRecord): AddressSnapshot {
  return {
    recipientName: address.recipientName,
    street: address.street,
    city: address.city,
    postalCode: address.postalCode,
    country: address.country,
    phone: address.phone,
  };
}

export class PartyCandidatesService {
  constructor(private readonly deps: PartyCandidatesDeps) {}

  /** The branch's candidates and preset on a channel now; `null` for an unknown or deleted branch. */
  resolve(organizationId: string, salesChannelId: string | null): Promise<ResolvedParties | null> {
    return this.deps.systemScope(SCOPE_REASON, () => this.#resolve(organizationId, salesChannelId));
  }

  /**
   * The root of an Organization's tree (T030): the contact rule's second Organization, read under
   * the system scope because the root may lie outside the caller's. An unknown Organization is its
   * own root, so only its own members can be eligible.
   */
  rootOf(organizationId: string): Promise<string> {
    return this.deps.systemScope(SCOPE_REASON, async () => {
      const organization = await this.deps.organizations.findById(organizationId);
      return organization ? rootIdOf(organization) : organizationId;
    });
  }

  /**
   * A contact's standing towards a branch (fix round, blocker 1): its eligibility and whether it
   * is an account of the branch itself or of the root of its tree. Read under the system scope —
   * a representative reaching the branch only would read a head-office account as missing — and
   * answering nothing more: an account outside both is `not_member` / `none`, as an unknown id
   * is, so the answer discloses no Organization. Every contact check of the create, the share,
   * `change_parties` and the operator's basket asks here.
   */
  contactFacts(customerAccountId: string, branchId: string): Promise<ContactFacts> {
    return this.deps.systemScope(SCOPE_REASON, async () => {
      const branch: OrganizationRecord | null = await this.deps.organizations.findById(branchId);
      if (branch === null || branch.deletedAt !== null) return { eligibility: 'not_member', relation: 'none' };
      const rootId = rootIdOf(branch);
      const account = await this.deps.customerAccounts.findById(customerAccountId);
      const eligibility = recipientEligibility(account, branch.id, rootId);
      if (eligibility === 'not_member' || account === null) return { eligibility: 'not_member', relation: 'none' };
      return { eligibility, relation: account.organizationId === branch.id ? 'branch' : 'head_office' };
    });
  }

  /**
   * The display names of these Organizations (T033, FR-005): a list names a quote's payer even
   * when another representative governs it, so the read runs under the system scope and answers
   * the name only. A deleted Organization keeps its name (FR-015); an unknown id is absent.
   */
  organizationNames(organizationIds: readonly string[]): Promise<Map<string, string>> {
    const ids = [...new Set(organizationIds)];
    if (ids.length === 0) return Promise.resolve(new Map());
    return this.deps.systemScope(SCOPE_REASON, async () => {
      const records: readonly OrganizationRecord[] = await this.deps.organizations.findByIds(ids);
      return new Map(records.map((record) => [record.id, displayName(record)]));
    });
  }

  /** The party-candidates route's answer; `null` for an unknown or deleted branch. */
  describe(query: PartyCandidatesQuery): Promise<AdminQuoteRequestPartyCandidatesResponse | null> {
    return this.deps.systemScope(SCOPE_REASON, async () => {
      const resolved = await this.#resolve(query.organizationId, query.salesChannelId ?? null);
      if (resolved === null) return null;
      const { branch, rootId, candidates, preset } = resolved;
      const isRoot = rootId === branch.id;
      const records = new Map(
        (await this.deps.organizations.findByIds([...new Set([rootId, ...candidates.map((c) => c.organizationId)])])).map(
          (record): [string, OrganizationRecord] => [record.id, record],
        ),
      );
      records.set(branch.id, branch);
      const ref = (id: string) => {
        const record = records.get(id);
        return { organizationId: id, name: record ? displayName(record) : '', taxId: record ? organizationCompanyTaxId(record) : null };
      };

      const answer: AdminQuoteRequestPartyCandidatesResponse = {
        branch: { ...ref(branch.id), isRoot },
        root: isRoot ? null : ref(rootId),
        candidates: await Promise.all(
          candidates.map(async (candidate) => ({ ...ref(candidate.organizationId), kind: candidate.kind, address: await this.#address(candidate) })),
        ),
        preset,
        contacts: await this.#contacts(branch.id, rootId, query.currentContactId),
      };
      if (query.currentContactId !== undefined) {
        const current = await this.deps.customerAccounts.findById(query.currentContactId);
        if (current !== null) answer.currentContact = contactParty(current, branch.id, rootId);
      }
      if (query.storedPayerId !== undefined) {
        answer.storedPayerIsCandidate =
          query.storedPayerId !== null && candidates.some((c) => c.organizationId === query.storedPayerId);
      }
      return answer;
    });
  }

  async #resolve(organizationId: string, salesChannelId: string | null): Promise<ResolvedParties | null> {
    const branch: OrganizationRecord | null = await this.deps.organizations.findById(organizationId);
    if (branch === null || branch.deletedAt !== null) return null;
    const rootId = rootIdOf(branch);
    const linked = await this.deps.linkedPayers(branch.id, { salesChannelId, at: this.deps.now() });
    const { candidates, preset } = payerCandidates({ branchId: branch.id, rootId, linked });
    return { branch, rootId, candidates, preset };
  }

  /**
   * FR-006: a linked payer whose link allows one address prints that address; any other
   * candidate prints its default billing address; none → `null`.
   */
  async #address(candidate: PayerCandidate): Promise<AddressSnapshot | null> {
    if (candidate.kind === 'linked' && candidate.addressScope === 'one' && candidate.billingAddressIds?.length === 1) {
      const [one] = await this.deps.addresses.findByIds(candidate.organizationId, candidate.billingAddressIds, { liveOnly: true });
      return one ? snapshotOf(one) : null;
    }
    const fallback = await this.deps.addresses.findDefault(candidate.organizationId, 'billing');
    return fallback ? snapshotOf(fallback) : null;
  }

  /**
   * The member accounts of the branch, then of the root, each with its eligibility (fix round
   * item 7): every live branch account — a blocked or anonymised one listed disabled — and only
   * the root's `eligible` accounts. The quote's current contact is listed while it is still an
   * account of either, whatever its standing (FR-010). An intermediate Organization's accounts
   * are never read (PQ-1 = A).
   */
  async #contacts(
    branchId: string,
    rootId: string,
    currentContactId: string | undefined,
  ): Promise<AdminQuoteRequestPartyCandidatesResponse['contacts']> {
    const sources: Array<{ organizationId: string; role: 'branch' | 'head_office' }> = [{ organizationId: branchId, role: 'branch' }];
    if (rootId !== branchId) sources.push({ organizationId: rootId, role: 'head_office' });
    const contacts: AdminQuoteRequestPartyCandidatesResponse['contacts'] = [];
    for (const source of sources) {
      for (const account of await this.deps.customerAccounts.listByOrganization(source.organizationId)) {
        const eligibility = recipientEligibility(account, branchId, rootId);
        // Members only are listed, so `not_member` cannot arise here.
        if (eligibility === 'not_member') continue;
        if (account.id !== currentContactId) {
          if (account.deletedAt !== null) continue;
          if (source.role === 'head_office' && eligibility !== 'eligible') continue;
        }
        const name = `${account.firstName ?? ''} ${account.lastName ?? ''}`.trim();
        contacts.push({
          customerAccountId: account.id,
          name: name === '' ? null : name,
          email: account.email,
          organizationId: source.organizationId,
          role: source.role,
          eligibility,
        });
      }
    }
    return contacts;
  }
}
