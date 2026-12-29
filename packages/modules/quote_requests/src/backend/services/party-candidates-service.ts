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
  type QuoteRequestParties,
  type QuoteRequestStatus,
} from '@endora-commerce/contracts';
import { contactParty, organizationParty } from './party-projection.js';
import { payerChangeable } from './party-rules.js';
import { payerCandidates, type PayerCandidate } from './payer-candidates.js';
import type { QuotePaidByAnother } from './quote-vat.js';
import { recipientEligibility, type RecipientEligibility } from './recipient-eligibility.js';

/**
 * The parties a quote may have — `specs/199-quote-request-parties/` T020 (research R-02, R-05,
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

/** The stored fields a detail's `parties` is read from (T034). */
export interface PartiesQuote {
  readonly organizationId: string;
  readonly customerAccountId: string;
  readonly payerOrganizationId: string | null;
  readonly payerFixedAt: Date | null;
  readonly status: QuoteRequestStatus;
  readonly salesChannelId: string | null;
}

export interface PartyCandidatesQuery {
  readonly organizationId: string;
  readonly salesChannelId?: string | null;
  /** The quote's stored payer, when the change dialog asks (`quoteRequestId` given). */
  readonly storedPayerId?: string | null;
  /** The quote's current contact, when the change dialog asks (`quoteRequestId` given). */
  readonly currentContactId?: string;
}

const SCOPE_REASON = 'quote_requests: the parties of a quote request (199 PQ-3)';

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

  /**
   * A quote's `parties` on a detail reply (T034, data-model §4, contracts/admin-api.md §6), read
   * under the system scope (PQ-3 = A: the payer and a head-office contact may lie outside the
   * operator's scope):
   *
   * - the branch, named even once deleted (FR-015), with its default billing address;
   * - the payer, `null` when empty, with its kind among the current candidates — `stored` when it
   *   is no longer one — and its FR-006 address. A customer reads it only once it is fixed (I-5);
   * - the contact, whatever became of the account (FR-010);
   * - `payerFixedAt`, and for the admin `payerChangeable`.
   */
  partiesOf(quote: PartiesQuote, audience: 'admin' | 'customer'): Promise<QuoteRequestParties> {
    return this.deps.systemScope(SCOPE_REASON, async () => {
      const resolved = await this.#resolve(quote.organizationId, quote.salesChannelId);
      const ids = [quote.organizationId, ...(quote.payerOrganizationId ? [quote.payerOrganizationId] : [])];
      const records = new Map((await this.deps.organizations.findByIds(ids)).map((record): [string, OrganizationRecord] => [record.id, record]));
      const branchRecord = records.get(quote.organizationId);
      const rootId = resolved?.rootId ?? (branchRecord ? rootIdOf(branchRecord) : quote.organizationId);
      const branchAddress = await this.deps.addresses.findDefault(quote.organizationId, 'billing');
      const branch = {
        ...(branchRecord
          ? organizationParty(branchRecord)
          : { organizationId: quote.organizationId, name: '', taxId: null, deleted: true }),
        address: branchAddress ? snapshotOf(branchAddress) : null,
      };

      const parties: QuoteRequestParties = {
        branch: { organizationId: branch.organizationId, name: branch.name, taxId: branch.taxId, address: branch.address, deleted: branch.deleted },
        contact: await this.#contactParty(quote.customerAccountId, quote.organizationId, rootId),
        payerFixedAt: quote.payerFixedAt?.toISOString() ?? null,
      };
      const payerVisible = audience === 'admin' || (quote.payerFixedAt !== null && quote.payerOrganizationId !== null);
      if (payerVisible) parties.payer = await this.#payerParty(quote.payerOrganizationId, records, resolved?.candidates ?? []);
      if (audience === 'admin') parties.payerChangeable = payerChangeable(quote);
      return parties;
    });
  }

  /**
   * The country of the address each quote prints for its payer (issue #3309), by the quote's id:
   * `null` when it prints none, no entry for a payer that no longer exists. The address is
   * {@link partiesOf}'s, read once per branch, channel and payer.
   */
  payerCountries(quotes: readonly QuotePaidByAnother[]): Promise<Map<string, string | null>> {
    return this.deps.systemScope(SCOPE_REASON, async () => {
      const records = new Map(
        (await this.deps.organizations.findByIds([...new Set(quotes.map((quote) => quote.payerOrganizationId))])).map(
          (record): [string, OrganizationRecord] => [record.id, record],
        ),
      );
      const known = new Map<string, string | null>();
      const countries = new Map<string, string | null>();
      for (const { id, organizationId, payerOrganizationId, salesChannelId } of quotes) {
        if (!records.has(payerOrganizationId)) continue;
        const key = `${organizationId} ${salesChannelId ?? ''} ${payerOrganizationId}`;
        let country = known.get(key);
        if (country === undefined) {
          const resolved = await this.#resolve(organizationId, salesChannelId);
          country = (await this.#payerParty(payerOrganizationId, records, resolved?.candidates ?? []))?.address?.country ?? null;
          known.set(key, country);
        }
        countries.set(id, country);
      }
      return countries;
    });
  }

  async #payerParty(
    payerId: string | null,
    records: ReadonlyMap<string, OrganizationRecord>,
    candidates: readonly PayerCandidate[],
  ): Promise<QuoteRequestParties['payer']> {
    if (payerId === null) return null;
    const record = records.get(payerId);
    const named = record
      ? organizationParty(record)
      : { organizationId: payerId, name: '', taxId: null, deleted: true };
    const candidate = candidates.find((c) => c.organizationId === payerId);
    const address = candidate
      ? await this.#address(candidate)
      : await this.deps.addresses.findDefault(payerId, 'billing').then((a) => (a ? snapshotOf(a) : null));
    return { ...named, address, kind: candidate ? candidate.kind : 'stored' };
  }

  async #contactParty(accountId: string, branchId: string, rootId: string): Promise<QuoteRequestParties['contact']> {
    const account = await this.deps.customerAccounts.findById(accountId);
    if (account !== null) return contactParty(account, branchId, rootId);
    // No account row at all: shown as gone, never dropped (FR-010).
    return { customerAccountId: accountId, name: null, email: '', organizationId: branchId, role: null, status: 'left' };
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
    const { candidates, preset } = payerCandidates({ branchId: branch.id, linked });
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
