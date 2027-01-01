import {
  ADDRESS_AUDIT_KEEP_KEYS,
  CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS,
  ORGANIZATION_AUDIT_KEEP_KEYS,
  customerDeletionCutoff,
  type AddressReadPort,
  type AddressServicePort,
  type CartAnonymizationPort,
  type CustomerAccountCommandPort,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type EmailDeliveryAnonymizationPort,
  type OrganizationDetailsPort,
  type PersonalOrganizationPort,
} from '@endora-commerce/contracts';
import {
  rethrowIfModuleDisabled,
  type AuditRedactionPort,
  type AuditRedactionTarget,
} from '@endora-commerce/platform/kernel';

/**
 * Issue #3585 — the version of the rules {@link CustomerAnonymizationService} redacts
 * a subject's audit history by: the targets it names and the
 * `AuditRedactionPort` inputs it passes. `customer_accounts` records it on the
 * account once a redaction has succeeded, and the sweep redacts every
 * anonymized account below it again. **Raise it by one whenever those rules
 * change**, and the accounts anonymized before the change are taken up with no
 * other code.
 *
 * 1 — #3585: the network details of every row the subject caused, wherever it
 * sits, and its personal organization's rows naming nobody.
 */
export const HISTORY_REDACTION_RULES_VERSION = 1;

/**
 * Issue #3585 — the most accounts anonymized under older rules one sweep
 * redacts again. The tick runs once a day; a re-redaction is about a dozen
 * indexed statements, so a batch is seconds of work beside the day's
 * anonymizations, and a backlog of 15,000 accounts drains in a month.
 */
export const HISTORY_REDACTION_BATCH_SIZE = 500;

/** One subject the sweep could not finish, and why. */
export interface AnonymizationSweepFailure {
  readonly customerAccountId: string;
  readonly error: unknown;
}

/**
 * What {@link CustomerAnonymizationService.sweep} throws once at the end of a sweep
 * in which any subject failed (issue #800): an `AggregateError` of the causes,
 * whose message names the failed account ids and never personal data, and which
 * keeps each cause beside its account id so the tick can log an admission
 * refusal per account (`specs/189-command-middleware/` D-296.11, issue #2161).
 */
export class AnonymizationSweepError extends AggregateError {
  readonly failures: readonly AnonymizationSweepFailure[];

  constructor(failures: readonly AnonymizationSweepFailure[], subjects: number) {
    super(
      failures.map((failure) => failure.error),
      `Anonymization sweep failed for ${failures.length} of ${subjects} account(s): ` +
        failures.map((failure) => failure.customerAccountId).join(', '),
    );
    this.name = 'AnonymizationSweepError';
    this.failures = Object.freeze([...failures]);
  }
}

/**
 * The permanent anonymization of deleted accounts (feature 040, US7 / FR-040).
 *
 * A deleted account can be restored within the retention window; after it this
 * service irreversibly scrubs its personal data. It is this module's since issue
 * #3955, because `customers`, which offers the deletion and the restore, can be
 * switched off and the anonymization must go on.
 *
 * The account writes and the work list are this module's own ports; the personal
 * organization is `organizations`', its addresses `addresses`', the reasons
 * written about carts `carts`' and the records of sent e-mails `email`'s. Each
 * owner records the one audit row that describes its own write. What is here is
 * the *order*.
 *
 * **The order of the sweep (issue #800).** No transaction spans the three
 * owners, so the sweep is made restartable instead: the account's
 * `anonymizedAt` is the cascade's commit marker and is written **last** —
 * organisation, then its saved addresses, then the reasons written about the
 * account's carts (issue #920), then the records of the e-mails sent to the
 * account (issue #928), then the account. (The account's rows in the retired
 * personal address book were a step here, issue #927, until
 * `specs/173-b2c-address-book-merge/` release 2 dropped that table.) Until that last
 * write commits the account is still on `listDueForAnonymization`, and every
 * earlier step converges (each writes only what is still missing and audits only
 * what it wrote), so the next tick finishes whatever a crash left. The price
 * is that the organisation can be scrubbed while the account is not yet
 * anonymised, which is why `customers` refuses a restore past the retention
 * window by the sweep's own cutoff ({@link customerDeletionCutoff}) rather than
 * relying on `anonymizedAt` alone.
 *
 * **The subject's audit history (issue #844)** is erased after every other
 * scrub and before the account step, so "anonymised" keeps meaning one thing: an
 * account whose `anonymizedAt` is written has had its history erased too. The
 * redaction is idempotent, so a re-run finishes what a crash left of it.
 */
export class CustomerAnonymizationService {
  constructor(
    private readonly accounts: CustomerAccountReadPort,
    private readonly accountWrites: Pick<
      CustomerAccountCommandPort,
      'anonymize' | 'recordHistoryRedaction'
    >,
    private readonly personalOrganizations: PersonalOrganizationPort,
    /**
     * `addresses`' write port (`specs/173-b2c-address-book-merge/` OD-7): the
     * scrubbed personal Organization's saved addresses go with it.
     */
    private readonly addresses: Pick<AddressServicePort, 'anonymizeForOrganization'>,
    /**
     * `carts`' step (issue #920): the reasons operators and approvers wrote
     * about the account's carts. `carts` is `nonDeactivatable`,
     * so this step has no absent state to degrade in.
     */
    private readonly carts: CartAnonymizationPort,
    /**
     * `email`'s step (issue #928): the records of the e-mails sent to the
     * account. `email` is `nonDeactivatable`, so this step has no absent
     * state to degrade in either.
     */
    private readonly emailDeliveries: EmailDeliveryAnonymizationPort,
    /** Issue #844 — what the history step names and calls. */
    private readonly history: AnonymizedHistoryDeps,
  ) {}

  /**
   * Whether {@link sweep} with the same `retentionDays` and `now` would find a
   * subject to process — yes or no (issue #857). Each owner answers over its
   * half of the work list's own predicate: `customer_accounts` for the due
   * accounts at the same cutoff, then `organizations` for the personal
   * organisations an earlier rule left incompletely scrubbed (issue #923).
   *
   * Issue #3585 — and `customer_accounts` again for the anonymized accounts
   * whose history older redaction rules erased, so a re-redaction backlog is
   * not taken for an idle tick. With nothing on any side it answers no, and
   * the tick enters no scope.
   *
   * It fails open: an organisation-side question that cannot be answered counts
   * as yes, so a failing probe may cost an audit row and can never skip a
   * finish. A module switched off is re-thrown — the sweep would fail closed on
   * it too.
   */
  async hasDue(retentionDays: number, now: Date): Promise<boolean> {
    if (await this.accounts.hasDueForAnonymization(customerDeletionCutoff(retentionDays, now))) return true;
    if (await this.accounts.hasDueForHistoryRedaction(HISTORY_REDACTION_RULES_VERSION)) return true;
    try {
      return await this.personalOrganizations.hasIncompletelyScrubbed();
    } catch (error) {
      rethrowIfModuleDisabled(error);
      return true;
    }
  }

  /**
   * Permanently anonymizes every soft-deleted account whose retention window
   * has elapsed (`deletedAt + retentionDays < now`), and finishes every subject
   * an earlier run left incomplete. Returns the number of subjects processed,
   * anonymised, finished or redacted again. Called by the repeatable sweep
   * worker.
   *
   * **The work list is every subject not fully scrubbed under the current
   * rule (issue #923)**, not only the accounts never scrubbed: the accounts
   * `customer_accounts` reports due, then the anonymised member of each
   * personal organisation `organizations` reports as incompletely scrubbed,
   * each subject once. Every one runs through the same cascade, which writes
   * only what is missing (#800), so finishing an earlier scrub records one
   * audit row per object it changes and announces nothing again. A member not
   * yet anonymised is left to the due list: it is either on it already (an
   * interrupted cascade) or a live account. An organisation with no member row
   * is not reached — the cascade is keyed on the account, and account rows
   * are only ever soft-deleted.
   *
   * **Then one batch of accounts anonymized under older redaction rules
   * (issue #3585)**: at most {@link HISTORY_REDACTION_BATCH_SIZE} anonymized
   * accounts below {@link HISTORY_REDACTION_RULES_VERSION}, in id order, each
   * not already on the work list. Each has its history redacted again by the
   * current rules ({@link redactAgain}) and nothing else. There is no stored
   * cursor: the version is written as each succeeds, which takes it off the
   * list, so the next tick's batch starts where this one stopped. One that
   * fails keeps its version and is first in the next tick's batch.
   *
   * Each subject is its own unit: one that fails stays unfinished and is
   * retried on the next tick, and does not stop the subjects behind it. When
   * any failed, the sweep throws once at the end, naming the failed account
   * ids (never personal data), so the tick is recorded as failed. A module
   * that is off while a work list is read fails the tick closed.
   */
  async sweep(retentionDays: number, now: Date): Promise<number> {
    const work = await this.workList(customerDeletionCutoff(retentionDays, now));
    const redactAgain = (
      await this.accounts.listDueForHistoryRedaction(HISTORY_REDACTION_RULES_VERSION, HISTORY_REDACTION_BATCH_SIZE)
    ).filter((account) => !work.has(account.id));
    let completed = 0;
    const failures: AnonymizationSweepFailure[] = [];
    const attempt = async (customerAccountId: string, step: () => Promise<void>): Promise<void> => {
      try {
        await step();
        completed += 1;
      } catch (error) {
        // A module that is off fails the whole tick closed. Anything else is
        // this one account's failure: it is still due, the next tick retries
        // it, and the accounts behind it must not wait on it (issue #800).
        rethrowIfModuleDisabled(error);
        failures.push({ customerAccountId, error });
      }
    };
    for (const [customerAccountId, account] of work) await attempt(customerAccountId, () => this.anonymizeOne(account));
    for (const account of redactAgain) await attempt(account.id, () => this.redactAgain(account));
    if (failures.length > 0) throw new AnonymizationSweepError(failures, work.size + redactAgain.length);
    return completed;
  }

  /**
   * The due accounts first, then the anonymised members of the personal
   * organisations an earlier scrub left incomplete (issue #923), without
   * duplicates, keyed by account id. Read in full before any subject is
   * processed.
   */
  private async workList(cutoff: Date): Promise<Map<string, CustomerAccountRecord>> {
    const work = new Map<string, CustomerAccountRecord>();
    for (const account of await this.accounts.listDueForAnonymization(cutoff)) work.set(account.id, account);
    for (const organizationId of await this.personalOrganizations.listIncompletelyScrubbed()) {
      // Every member, not only the live ones: the subject is the soft-deleted one.
      for (const member of await this.accounts.listByOrganization(organizationId)) {
        if (member.anonymizedAt != null && !work.has(member.id)) work.set(member.id, member);
      }
    }
    return work;
  }

  /** The cascade for one account, in the order that makes it restartable. */
  private async anonymizeOne(account: CustomerAccountRecord): Promise<void> {
    const customerAccountId = account.id;
    // Feature 051 — a personal (B2C) organization backs exactly one customer.
    // Once that customer is soft-deleted the org has no live member, so the
    // scrub cascades: the owner renames it, blanks its address and soft-deletes
    // it. Company (multi-member) orgs are never touched, and the owner decides
    // that. It answers the org again on a repeat call, having written only what
    // was still missing, so a re-run after a crash reaches the addresses.
    const organization = await this.personalOrganizations.anonymizeIfOrphaned(customerAccountId);
    // `specs/173-b2c-address-book-merge/` OD-7 — and its saved addresses,
    // which are the customer's one address book, are cleared and blanked.
    // Order snapshots are copies on `orders`' rows and stay as they are.
    if (organization) await this.addresses.anonymizeForOrganization(organization.id);
    // Issue #920 — and the reasons written about the account's carts, on any
    // account: a company member's basket is theirs too.
    await this.carts.anonymizeForCustomerAccount(customerAccountId);
    // Issue #928 — and the records of the e-mails sent to the account's
    // address, read while the account still holds it. An account already
    // anonymised holds its marker instead, which nothing was ever sent to.
    if (account.anonymizedAt == null) await this.emailDeliveries.anonymizeForRecipient(account.email);
    // Issue #844 — and the history written about the subject is erased in place.
    await this.redactHistory(customerAccountId, organization?.id ?? null);
    // Issue #3585 — the rules that erased it, written only once they succeeded.
    await this.accountWrites.recordHistoryRedaction(customerAccountId, HISTORY_REDACTION_RULES_VERSION);
    // Last: `anonymizedAt` takes the account off the work list (issue #800).
    await this.accountWrites.anonymize(customerAccountId);
  }

  /**
   * Issue #3585 — an account anonymized under older redaction rules: its
   * history is redacted again with the same input a new anonymization passes,
   * then the current version is written. No other step runs: no account or
   * organization write, no address, cart or e-mail scrub, and
   * `customer_account.anonymized.v1` is not announced again. A re-run that
   * finds nothing to erase writes no `audit.redacted` row (the redaction
   * writes its marker only on a run that changed something, or on a subject's
   * first) and still raises the version.
   */
  private async redactAgain(account: CustomerAccountRecord): Promise<void> {
    await this.redactHistory(account.id, await this.personalOrganizationOf(account));
    await this.accountWrites.recordHistoryRedaction(account.id, HISTORY_REDACTION_RULES_VERSION);
  }

  /**
   * The personal organization an anonymized account's history names, read
   * without writing: the account's organization when it is personal and has
   * no live member — the predicate by which `anonymizeIfOrphaned` answered it
   * at anonymization. The organization row is soft-deleted, never removed, so
   * an account anonymized long ago is still answered. A company organization,
   * or one with a live member, answers `null`, and only the account is named.
   */
  private async personalOrganizationOf(account: CustomerAccountRecord): Promise<string | null> {
    const organization = await this.history.organizations.findById(account.organizationId);
    if (organization === null || !organization.isPersonal) return null;
    const live = await this.accounts.listByOrganization(organization.id, { activeOnly: true });
    return live.length === 0 ? organization.id : null;
  }

  /**
   * Step 3 of the cascade (issue #844): the audit rows about the account and,
   * for an individual, about its personal organisation and every address it
   * ever had there. The ids are named here, from the subject's own records; a
   * company organisation is never named, because `anonymizeIfOrphaned` answers
   * `null` for it.
   *
   * The rows of the retired personal address book were a target too, until
   * `specs/173-b2c-address-book-merge/` release 2 dropped the table their ids
   * were read from. Their states hold only ids, codes, booleans and dates,
   * which the redaction keeps in any case, so leaving them out changes nothing
   * it writes. The entries a customer wrote about the book (before 0.110.0)
   * carry no IP address or user agent and no acting customer, so there was
   * nothing else on them for the redaction to erase.
   *
   * Issue #3585 — beyond the named targets, the redaction also erases the IP
   * address and the user agent of every row the subject caused, wherever it
   * sits, by the one rule the platform applies: no operator named, and the
   * subject as the acting customer, the impersonated customer or an
   * escape-hatch row's customer actor — or, naming nobody, a row about the
   * account or the personal organization, which is passed for that reason. On
   * those rows the state, the action, the object and the time stay. The
   * redaction writes audit rows only; consents and withdrawal statements stay
   * in their own stores.
   */
  private async redactHistory(customerAccountId: string, organizationId: string | null): Promise<void> {
    const targets: AuditRedactionTarget[] = [
      {
        objectType: 'customer_account',
        objectIds: [customerAccountId],
        keepKeys: CUSTOMER_ACCOUNT_AUDIT_KEEP_KEYS,
      },
    ];
    if (organizationId !== null) {
      targets.push(
        { objectType: 'organization', objectIds: [organizationId], keepKeys: ORGANIZATION_AUDIT_KEEP_KEYS },
        {
          objectType: 'address',
          objectIds: await this.history.addressReads.listIdsForOrganization(organizationId, {
            includeDeleted: true,
          }),
          keepKeys: ADDRESS_AUDIT_KEEP_KEYS,
        },
      );
    }
    await this.history.redaction.redact({
      reason: 'anonymization',
      subject: { objectType: 'customer_account', objectId: customerAccountId },
      // Owner ruling on #844: the IP and user agent of the rows it wrote itself.
      subjectActorAccountId: customerAccountId,
      // Issue #3585: and of every row it caused, wherever the row sits. A
      // company organization is nobody's personal one, so `null` for a member.
      subjectPersonalOrganizationId: organizationId,
      networkDetailsOutsideTargets: 'subject-caused',
      targets: targets.filter((target) => target.objectIds.length > 0),
    });
  }
}

/**
 * What {@link CustomerAnonymizationService} needs to erase an anonymised subject's
 * audit history (issue #844).
 */
export interface AnonymizedHistoryDeps {
  /** The platform-owned `auditRedactionService`. */
  readonly redaction: AuditRedactionPort;
  /** `addresses`' read: every address id of the personal organisation. */
  readonly addressReads: Pick<AddressReadPort, 'listIdsForOrganization'>;
  /**
   * Issue #3585 — `organizations`' row read: the personal organization of an
   * account anonymized under older rules, without re-running its scrub.
   */
  readonly organizations: Pick<OrganizationDetailsPort, 'findById'>;
}
