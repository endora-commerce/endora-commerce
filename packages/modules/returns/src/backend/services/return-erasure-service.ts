import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { EmailDeliveryErasurePort, ObjectStoragePort, PaymentStatementReasonErasurePort, StoredObjectErasurePort } from '@endora-commerce/contracts';
import type { Command, CommandBus, ErasureGrant } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled, type ErasurePassAccounts, type ErasurePassPage } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { keepsRefundAccountOnErasure } from '../domain/erased-refund-account.js';
import { withoutDeductionReasons } from '../domain/settlement-decision.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseAttachment } from '../entities/return-case-attachment.entity.js';
import { ReturnCaseComment } from '../entities/return-case-comment.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import { lockLastRefunds } from './return-refund-account-service.js';

/** What the erasure of an account clears on its cases, as its audit entry names it. */
export const ERASED_FIELDS = [
  'contact',
  'returnAddress',
  'deductionReason',
  'consumerName',
  'confirmationEmail',
  'refundAccountNumber',
  'refundMethodConsentNote',
  'withdrawalReceivedNote',
  'withdrawalMarkReason',
  'reimbursementExcludedReason',
  'goodsNotExpectedReason',
  'alternativeConsentNote',
  'withdrawalComment',
] as const;

/**
 * Erasing a customer's personal data from their return cases
 * (`specs/180-off-platform-complaints/` FR-B43, D-8, research R-15).
 *
 * Feature 180 is what makes `returns` hold personal data — the contact data, the
 * ship-back address and the files of a case — so it is what makes it take part in the
 * customer anonymisation: on every case **filed by** the account the contact and the
 * address are nulled, the operator's reason for an amount withheld on a line cleared (issue
 * #2787, ruling Q-7 — an issued debit note keeps its own snapshot), the comment sent with a
 * withdrawal deleted (issue #905), the refund account number cleared unless a transfer can still
 * follow (issue #905, owner decision of 2026-12-29: the refund account number of an erased account is
 * kept until 30 days after payout; the hourly pass of `ReturnRefundAccountService` clears it later), and
 * `personal_data_erased_at` stamped, and every file of those cases
 * and every pending upload of the account goes, bytes first, then the row. Lines,
 * purchase data and the other comments stay, so the case remains workable. One audited Command per
 * account run, names and counts only. The event erases at once; the two passes this
 * module registers (`ctx.erasurePass`, issue #3915) erase what that missed, once a day, also while
 * the module is off: the cases, and the reasons `payments` keeps of their refund statements.
 *
 * **Two erasures of one account may run at once** — the event's subscriber and the daily
 * sweep, or two sweeps. Each run therefore takes a transaction-scoped advisory lock keyed by
 * the account inside its Command, and reads the cases and files only **after** it holds the
 * lock: the second run then finds what the first left — nothing — and records nothing. A
 * file whose bytes are already gone (a run that deleted them and then rolled back) counts as
 * deleted.
 */

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const RETURNS_ERASE_FOR_ACCOUNT_REASON = 'returns: erase the personal data of an anonymised customer account';

/**
 * What the erasure asks of other modules. The event resolves them as usual; the pass takes them from
 * its run, where they are open also while their owner is off.
 */
export interface ReturnErasurePorts {
  /** `email`'s log of what was sent, which names the address a withdrawal statement gave (issue #905). */
  readonly emailDeliveries: EmailDeliveryErasurePort;
  /** The files' bytes, in `assets_library`'s object store (research R-12). */
  readonly files: StoredObjectErasurePort;
  /**
   * Why an operator stated the outcome of a case's refund is free text about the customer, and
   * `payments` keeps it on the refund's record (issue #3419). `null` while `payments` cannot answer:
   * the next pass clears it.
   */
  readonly refundReasons: PaymentStatementReasonErasurePort | null;
}

export interface ReturnErasureServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** {@link ReturnErasurePorts}, for the event and for the expired uploads. */
  readonly ports: () => ReturnErasurePorts;
  readonly now?: () => Date;
  /**
   * The erasure grant of `return_case.erase_personal_data` (`specs/189-command-middleware/`
   * D-296.13), which this module's `registerModule` received from `ctx.erasureGrant`. Both
   * triggers' Command carries it; without it the composed bus refuses it `COMMAND_ERASURE_UNBOUND`.
   */
  readonly erasure: ErasureGrant;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}

export class ReturnErasureService {
  constructor(private readonly deps: ReturnErasureServiceDeps) {}

  /** The event's body: erase in the system scope — there is no request behind it. */
  eraseForAccount(customerAccountId: string): Promise<number> {
    return withSystemScope(RETURNS_ERASE_FOR_ACCOUNT_REASON, async () => {
      const ports = this.deps.ports();
      const erased = await this.eraseCases(customerAccountId, ports);
      try {
        if (ports.refundReasons !== null) await this.eraseRefundReasons(customerAccountId, ports.refundReasons);
      } catch (error) {
        // The erasure of the cases stands; the pass finds what is left.
        rethrowIfModuleDisabled(error);
        this.deps.log.warn(
          { error: error instanceof Error ? error.message : String(error) },
          'returns: the reason of a refund statement was not cleared; the daily erasure retries',
        );
      }
      return erased;
    });
  }

  /** Erase one account's cases; answers how many were stamped. Runs inside a system scope. */
  async eraseCases(customerAccountId: string, ports: Pick<ReturnErasurePorts, 'emailDeliveries' | 'files'>): Promise<number> {
    // A cheap look first, so the pass does not open a transaction per account for nothing.
    const em = this.deps.emFactory();
    const pending =
      (await em.count(ReturnCase, { customerAccountId, personalDataErasedAt: null })) +
      (await em.count(ReturnCaseAttachment, { customerAccountId }));
    if (pending === 0) return 0;
    await this.#forgetStatedAddresses(customerAccountId, ports.emailDeliveries);
    return this.deps.commandBus.run(
      eraseReturnPersonalDataCommand(
        customerAccountId,
        this.now(),
        (row) => this.deleteObject(row, ports.files),
        this.deps.erasure,
      ),
    );
  }

  /**
   * The addresses the account's withdrawal statements gave leave `email`'s log of the mail about those
   * cases too, before the statements forget them (issue #905). `customers` does it for the account's own.
   */
  async #forgetStatedAddresses(customerAccountId: string, emailDeliveries: EmailDeliveryErasurePort): Promise<void> {
    const statements = await this.deps
      .emFactory()
      .find(ReturnWithdrawalStatement, { customerAccountId, confirmationEmail: { $ne: null } }, { fields: ['returnCaseId', 'confirmationEmail'] });
    const casesByAddress = new Map<string, string[]>();
    for (const { returnCaseId, confirmationEmail } of statements) {
      const address = confirmationEmail!.trim().toLowerCase();
      casesByAddress.set(address, [...(casesByAddress.get(address) ?? []), returnCaseId]);
    }
    // Every e-mail about a case carries its id in `meta.returnCaseId`.
    for (const [recipient, ids] of casesByAddress) {
      await emailDeliveries.anonymizeForAccount(customerAccountId, { recipient, about: { field: 'returnCaseId', ids } });
    }
  }

  /** Of every erased case, so a reason stated after its erasure goes too. */
  async eraseRefundReasons(customerAccountId: string, refundReasons: PaymentStatementReasonErasurePort): Promise<void> {
    const cases = await this.deps
      .emFactory()
      .find(ReturnCase, { customerAccountId, personalDataErasedAt: { $ne: null }, orderId: { $ne: null } }, { fields: ['id'] });
    if (cases.length > 0) await refundReasons.eraseForAccount(customerAccountId, cases.map((c) => c.id));
  }

  /** Whether any customer's case still holds its data: yes or no, outside any scope. */
  hasCases(): Promise<boolean> {
    return this.#any(`"personal_data_erased_at" is null`);
  }

  /** Whether any erased case can have a refund. */
  hasErasedCases(): Promise<boolean> {
    return this.#any(`"personal_data_erased_at" is not null and "order_id" is not null`);
  }

  async #any(condition: string): Promise<boolean> {
    const rows = (await this.deps
      .emFactory()
      .getConnection()
      .execute(`select exists (select 1 from "return_cases" where "customer_account_id" is not null and ${condition}) as "any"`)) as Array<{
      any: boolean;
    }>;
    return rows[0]?.any === true;
  }

  /** Delete pending uploads past their expiry: the object, then the row. Answers how many. */
  async sweepExpiredUploads(now: Date): Promise<number> {
    const em = this.deps.emFactory();
    const expired = await em.find(ReturnCaseAttachment, { returnCaseId: null, expiresAt: { $lt: now } }, { limit: 500 });
    for (const row of expired) {
      await this.deleteObject(row, this.deps.ports().files);
      // command-coverage-ignore: an unclaimed upload past its 24-hour life is a staging
      // row nobody filed; deleting it is housekeeping, not a domain change (research R-11).
      await em.nativeDelete(ReturnCaseAttachment, { id: row.id });
    }
    return expired.length;
  }

  private async deleteObject(
    row: Pick<ReturnCaseAttachment, 'storageBackend' | 'storageLocator'>,
    files: StoredObjectErasurePort,
  ): Promise<void> {
    if (!row.storageBackend || !row.storageLocator) return;
    await files.deleteOwn({ backend: row.storageBackend, locator: row.storageLocator });
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /**
   * The accounts with an erased case whose refund still has a stated reason, paged by what `payments`
   * still has: a case done is not offered again, and a reason stated after the erasure is.
   */
  async accountsWithStatedReasons(
    { after, limit }: Pick<ErasurePassPage, 'after' | 'limit'>,
    refundReasons: Pick<PaymentStatementReasonErasurePort, 'listStated'> | null,
  ): Promise<ErasurePassAccounts> {
    const keys = refundReasons === null ? [] : await refundReasons.listStated({ after, limit });
    // A refund's key is the case's id where this module asked for it; another caller's may be anything.
    const ids = keys.filter((key) => UUID.test(key));
    const cases =
      ids.length === 0
        ? []
        : await this.deps
            .emFactory()
            .find(ReturnCase, { id: { $in: ids }, customerAccountId: { $ne: null }, personalDataErasedAt: { $ne: null } }, { fields: ['customerAccountId'] });
    return {
      accounts: [...new Set(cases.map((c) => c.customerAccountId!))],
      next: keys.length < limit ? null : keys[keys.length - 1]!,
    };
  }

  /** The next page of accounts whose cases still hold their data. */
  async accounts({ after, limit }: { readonly after: string | null; readonly limit: number }): Promise<readonly string[]> {
    // unfiltered-query-builder: the erasure pass goes through the accounts of every
    // Organization, to erase the personal data in the returns of those that were anonymised.
    const rows = (await this.deps
      .emFactory()
      .createQueryBuilder(ReturnCase, 'c')
      .select('c.customerAccountId', true)
      // A guest case has no account to anonymise (`specs/181-guest-complaints/` FR-075):
      // it is never offered here, and a null would end the page cursor.
      .where({
        personalDataErasedAt: null,
        customerAccountId: after === null ? { $ne: null } : { $gt: after },
      })
      .orderBy({ customerAccountId: 'asc' })
      .limit(limit)
      .execute()) as Array<{ customerAccountId: string }>;
    return rows.map((r) => r.customerAccountId);
  }
}

/** The bytes of this module's files, while it is on: the store itself, which a pass is not given. */
export function ownFilesIn(storage: Pick<ObjectStoragePort, 'getForBackend'>): StoredObjectErasurePort {
  return {
    async deleteOwn({ backend, locator }) {
      const store = await storage.getForBackend(backend as never);
      try {
        await store.delete({ locator });
      } catch (error) {
        // Already gone is deleted: the object a rolled-back run removed is not missing data.
        if (!isAlreadyGone(error)) throw error;
      }
    },
  };
}

/** The advisory-lock namespace of an account's erasure (the first key of the two-key form). */
const ERASURE_LOCK_NAMESPACE = 180;

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const RETURNS_ERASE_PERSONAL_DATA_ACTION = 'return_case.erase_personal_data';

/**
 * `return_case.erase_personal_data` — one entry per account run; counts and field names only.
 * Holds the account's erasure lock for the transaction and reads under it, so a concurrent
 * run of the same account waits and then finds nothing left, recording nothing.
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13, FR-066): the manifest lists
 * it in `erasureActions`, since no field set carries it, and it carries `erasure`, the grant this
 * module received from `ctx.erasureGrant`. The bus runs it only with that grant, and only then past
 * a deployment's catch-all or prefix `admit` (D-296.11, D-296.12).
 */
export function eraseReturnPersonalDataCommand(
  customerAccountId: string,
  at: Date,
  deleteObject: (row: ReturnCaseAttachment) => Promise<void>,
  erasure: ErasureGrant,
): Command<number> {
  return {
    action: RETURNS_ERASE_PERSONAL_DATA_ACTION,
    objectType: 'return_case',
    objectId: customerAccountId,
    erasure,
    run: async ({ em }) => {
      await em
        .getConnection()
        .execute(
          'select pg_advisory_xact_lock(?::int, hashtext(?))',
          [ERASURE_LOCK_NAMESPACE, customerAccountId],
          'all',
          em.getTransactionContext(),
        );
      // Issue #905 — the cases, then their refunds, under lock before anything is decided: a settlement
      // (which writes the case under its lock) or a payout confirmation (the refund under its own) that
      // is under way is waited for, and one that comes later waits for this.
      const cases = await em.find(
        ReturnCase,
        { customerAccountId, personalDataErasedAt: null },
        {
          fields: ['id', 'refundAccountNumber', 'consumerWithdrawal', 'resolutionType', 'closedAt', 'nothingOwed'],
          lockMode: LockMode.PESSIMISTIC_WRITE,
          disableIdentityMap: true,
        },
      );
      const caseIds = cases.map((c) => c.id);
      const lastRefunds = await lockLastRefunds(em, caseIds);
      // Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
      // until 30 days after payout). Issue #905 — whether nothing is owed is the case's stored marker, not
      // judged again here: that would read the order outside this transaction; the hourly pass clears a
      // number kept before the marker appears.
      const keptIds = new Set(
        cases
          .filter((c) => c.refundAccountNumber != null && keepsRefundAccountOnErasure(c, lastRefunds.get(c.id) ?? null, at))
          .map((c) => c.id),
      );
      const files = await em.find(ReturnCaseAttachment, {
        $or: [...(caseIds.length > 0 ? [{ returnCaseId: { $in: caseIds } }] : []), { customerAccountId }],
      });
      if (caseIds.length === 0 && files.length === 0) return { result: 0, skipAudit: true };
      // The bytes before the rows: a row left behind is erased again, an object left
      // behind would be unreachable.
      for (const row of files) await deleteObject(row);
      const fileIds = files.map((f) => f.id);
      if (caseIds.length > 0) {
        await em.nativeUpdate(
          ReturnCase,
          { id: { $in: caseIds } },
          {
            contact: null,
            returnAddress: null,
            personalDataErasedAt: at,
            // Issue #905 — what an operator wrote freely; the dates, who and what was agreed stay.
            // So does the day a marked withdrawal was received (issue #3778): the settlement counts from it.
            refundMethodConsentNote: null,
            withdrawalReceivedNote: null,
            withdrawalMarkReason: null,
            reimbursementExcludedReason: null,
            goodsNotExpectedReason: null,
            alternativeConsentNote: null,
          },
        );
        // Issue #905 — the account number, except where a transfer can still follow; the hourly pass clears those.
        const clearedIds = caseIds.filter((id) => !keptIds.has(id));
        if (clearedIds.length > 0) await em.nativeUpdate(ReturnCase, { id: { $in: clearedIds } }, { refundAccountNumber: null });
        await em.nativeUpdate(ReturnCaseItem, { returnCaseId: { $in: caseIds }, deductionReason: { $ne: null } }, { deductionReason: null });
        await eraseDecisionReasons(em, caseIds);
        // Issue #905 (owner ruling of 2026-11-07) — a withdrawal statement is the shop's
        // evidence and stays; the name and the address of who sent it do not.
        await em.nativeUpdate(
          ReturnWithdrawalStatement,
          { returnCaseId: { $in: caseIds } },
          { consumerName: null, confirmationEmail: null, submissionDigest: null },
        );
        await eraseWithdrawalComments(em, caseIds, customerAccountId);
      }
      if (fileIds.length > 0) await em.nativeDelete(ReturnCaseAttachment, { id: { $in: fileIds } });
      return {
        result: caseIds.length,
        before: null,
        // Issue #905 — how many cases kept the number: a count, never the number.
        after: { caseCount: caseIds.length, attachmentCount: fileIds.length, fields: [...ERASED_FIELDS], refundAccountsKept: keptIds.size },
      };
    },
  };
}

/**
 * Issue #905 — the comment a consumer sent with the withdrawal function
 * is free text of theirs, so it goes with the name and the address. It is stored as the case's first
 * comment, written by the account in the Command that wrote the statement, before the statement: the
 * account's comments on the case up to the statement's own creation. Later replies, and the comment of
 * a return filed through the returns form, stay as every other comment does.
 */
export async function eraseWithdrawalComments(em: EntityManager, caseIds: readonly string[], customerAccountId: string): Promise<void> {
  const statements = await em.find(
    ReturnWithdrawalStatement,
    { returnCaseId: { $in: [...caseIds] }, channel: { $in: [...WITHDRAWAL_FUNCTION_CHANNELS] } },
    { fields: ['returnCaseId', 'createdAt'] },
  );
  for (const statement of statements) {
    await em.nativeDelete(ReturnCaseComment, {
      returnCaseId: statement.returnCaseId,
      authorCustomerAccountId: customerAccountId,
      createdAt: { $lte: statement.createdAt },
    });
  }
}

/** The doors of the withdrawal function, whose statement can carry a comment (`withdrawalChannelSchema`). */
const WITHDRAWAL_FUNCTION_CHANNELS = ['withdrawal_function', 'withdrawal_function_public'] as const;

/**
 * Issue #2903 — the same reasons inside the decision of an unfinished
 * settlement. The settlement still finishes: a document it issues then states
 * the generic wording.
 */
export async function eraseDecisionReasons(em: EntityManager, caseIds: readonly string[]): Promise<void> {
  const unfinished = await em.find(
    ReturnCase,
    { id: { $in: [...caseIds] }, settlementDecidedAt: { $ne: null } },
    { fields: ['id', 'settlementDecision'], disableIdentityMap: true, lockMode: LockMode.PESSIMISTIC_WRITE },
  );
  for (const rc of unfinished) {
    await em.nativeUpdate(ReturnCase, { id: rc.id }, { settlementDecision: withoutDeductionReasons(rc.settlementDecision) });
  }
}

/**
 * Whether an object store's refusal to delete says the object is not there: the local
 * store's `ENOENT`, a cloud store's 404 or `NoSuchKey`, anywhere in the `cause` chain.
 */
export function isAlreadyGone(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth += 1) {
    const e = current as {
      code?: unknown;
      name?: unknown;
      status?: unknown;
      statusCode?: unknown;
      $metadata?: { httpStatusCode?: unknown };
      cause?: unknown;
    };
    if (e.code === 'ENOENT' || e.code === 404 || e.name === 'NoSuchKey' || e.name === 'NotFound') return true;
    if (e.status === 404 || e.statusCode === 404 || e.$metadata?.httpStatusCode === 404) return true;
    current = e.cause;
  }
  return false;
}
