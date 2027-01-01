import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  maskBankAccountNumber,
  normalizeBankAccountNumber,
  type RecordRefundAccountRequest,
  type RefundAccount,
  type RefundAccountView,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { caseReference } from '../domain/case-reference.js';
import { consentDateRefusal, withdrawalStatedAt } from '../domain/consumer-withdrawal.js';
import {
  KEPT_FOR_PAYOUT_SQL,
  erasedRefundAccountKeptUntil,
  keepsRefundAccountOnErasure,
  keptForPayoutCutoff,
  refundMayStillBeOwed,
} from '../domain/erased-refund-account.js';
import { Refund } from '../entities/refund.entity.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import type { AdminBell } from './notifications/admin-bell.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';

/**
 * The bank account a consumer's refund goes to, and their consent to a transfer (issue #905;
 * Directive 2011/83 art. 13(1)), for a payment that cannot be returned the way it came.
 *
 * The consumer may give both with the withdrawal; an operator records them when they come by
 * e-mail or telephone. The consent belongs to the account it was given for: another number without
 * a new consent has none, and withdrawing the consent clears both.
 *
 * The number is personal data. It is read in full only through {@link read}, which leaves an audit
 * entry; every other view shows it masked, and no audit entry holds it.
 */

export const RETURNS_REFUND_ACCOUNT_SCOPE_REASON = 'returns: clear the account numbers no refund needs any more';

/** How long a closed case whose refund is paid out keeps the number. */
export const REFUND_ACCOUNT_RETENTION_DAYS = 30;
export const REFUND_ACCOUNT_BATCH_SIZE = 200;
const DAY_MS = 86_400_000;

export interface ReturnRefundAccountServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** A case that ended without a refund takes no account number any more. */
  readonly graphService: Pick<ReturnStatusGraphService, 'loadGraph'>;
  readonly now?: () => Date;
  /**
   * Issue #905 — tells the administrators of a number the hourly pass
   * could not clear, once per case. Absent: the log alone says it.
   */
  readonly bell?: Pick<AdminBell, 'announceRefundAccountNotCleared'>;
}

export class ReturnRefundAccountService {
  constructor(private readonly deps: ReturnRefundAccountServiceDeps) {}

  /** The whole number, for the person who makes the transfer. Who read it is recorded. */
  async read(id: string): Promise<RefundAccount> {
    assertCaseId(id);
    return this.deps.commandBus.run<RefundAccount>({
      action: 'return_case.refund_account.read',
      objectType: 'return_case',
      objectId: id,
      run: async ({ em }) => {
        const rc = await em.findOne(ReturnCase, { id });
        if (!rc) throw caseNotFound();
        const accountNumber = rc.refundAccountNumber ?? null;
        if (accountNumber === null) return { result: { accountNumber }, skipAudit: true };
        return { result: { accountNumber }, before: null, after: { hasRefundAccount: true } };
      },
    });
  }

  /** Record or replace what the consumer gave the shop outside the storefront. */
  async record(id: string, input: RecordRefundAccountRequest): Promise<void> {
    assertCaseId(id);
    const accountNumber = normalizeBankAccountNumber(input.accountNumber);
    await this.deps.commandBus.run<void>({
      action: 'return_case.refund_account.record',
      objectType: 'return_case',
      objectId: id,
      run: async ({ em, actor }) => {
        const rc = await loadLocked(em, id);
        // An unknown case answers 404 first, then a number that is not one, then what the case allows.
        if (accountNumber === null) {
          throw invalid('This is not a valid bank account number.', 'invalid_account_number');
        }
        const closed = (await this.deps.graphService.loadGraph()).isTerminal(rc.statusCode);
        const refusal = refundAccountRefusal(rc, closed, (await lockLastRefunds(em, [id])).get(id) ?? null);
        if (refusal) throw REFUSALS[refusal]();
        const before = refundAccountSnapshot(rc);
        const sameAccount = rc.refundAccountNumber === accountNumber;
        if (input.consent) {
          const givenAt = new Date(input.consent.givenAt);
          const refusal = consentDateRefusal(givenAt, withdrawalStatedAt(rc), this.now());
          if (refusal) {
            throw invalid(
              refusal === 'consent_in_future'
                ? 'The consent cannot be dated in the future.'
                : 'The consent cannot be dated before the consumer withdrew.',
              refusal,
            );
          }
          rc.refundMethodConsentAt = givenAt;
          rc.refundMethodConsentSource = 'operator_recorded';
          rc.refundMethodConsentNote = input.consent.note;
          rc.refundMethodConsentByAdminUserId = actor.actorAdminUserId;
        } else if (!sameAccount) {
          clearConsent(rc);
        }
        if (!sameAccount) await forgetNumber(em, rc);
        rc.refundAccountNumber = accountNumber;
        rc.refundAccountRejected = null;
        await em.flush();
        return { result: undefined, before, after: { ...refundAccountSnapshot(rc), refundAccountReplaced: !sameAccount } };
      },
    });
  }

  /** The consumer withdrew the consent, or the number was wrong: both go. Clearing none records nothing. */
  async clear(id: string): Promise<void> {
    assertCaseId(id);
    await this.deps.commandBus.run<void>({
      action: 'return_case.refund_account.clear',
      objectType: 'return_case',
      objectId: id,
      run: async ({ em }) => {
        const rc = await loadLocked(em, id);
        if (!rc.refundAccountNumber && !rc.refundMethodConsentAt) return { result: undefined, skipAudit: true };
        const before = refundAccountSnapshot(rc);
        await forgetNumber(em, rc);
        clearConsent(rc);
        await em.flush();
        return { result: undefined, before, after: { ...refundAccountSnapshot(rc), trigger: 'request' } };
      },
    });
  }

  /**
   * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
   * until 30 days after payout) — how many of the account's cases would keep their number if it were
   * erased now, for the dialog that deletes a customer. Read through the request's scope.
   */
  async keptOnErasure(customerAccountId: string): Promise<number> {
    if (!isUuidShape(customerAccountId)) return 0;
    const em = this.deps.emFactory();
    const cases = await em.find(ReturnCase, { customerAccountId, personalDataErasedAt: null, refundAccountNumber: { $ne: null } });
    if (cases.length === 0) return 0;
    const refunds = lastRefundOf(await em.find(Refund, { returnCaseId: { $in: cases.map((c) => c.id) } }));
    const now = this.now();
    return cases.filter((c) => keepsRefundAccountOnErasure(c, refunds.get(c.id) ?? null, now)).length;
  }

  /** Asked outside any tenant scope: whether a number is kept longer than it is needed. */
  async hasExpired(now: Date): Promise<boolean> {
    return anyRowExists(this.deps.emFactory(), [expired(now)]);
  }

  /**
   * One pass, inside the system scope the worker opened. The consent stays as evidence. A case that
   * fails holds back no other; the next pass tries it again, and the administrators are told of it
   * once (issue #905).
   */
  async clearExpired(now: Date, log: { warn(context: Record<string, unknown>, message: string): void }): Promise<number> {
    const rows = expired(now);
    let cleared = 0;
    let failed = 0;
    for (;;) {
      const due = await this.deps
        .emFactory()
        .execute<Array<{ id: string }>>(`select c."id" ${rows.from} order by c."closed_at" asc, c."id" asc limit ? offset ?`, [
          ...rows.params,
          REFUND_ACCOUNT_BATCH_SIZE,
          // The ones that failed are still due, and come first.
          failed,
        ]);
      for (const { id } of due) {
        try {
          await this.deps.commandBus.run<void>({
            action: 'return_case.refund_account.clear',
            objectType: 'return_case',
            objectId: id,
            run: async ({ em }) => {
              const rc = await loadLocked(em, id);
              if (!rc.refundAccountNumber) return { result: undefined, skipAudit: true };
              // Issue #905 — an erased customer's number is still needed if a payout came back meanwhile:
              // decided again under the case's lock and its refunds'.
              if (rc.personalDataErasedAt && keepsRefundAccountOnErasure(rc, (await lockLastRefunds(em, [id])).get(id) ?? null, now)) {
                return { result: undefined, skipAudit: true };
              }
              const before = refundAccountSnapshot(rc);
              await forgetNumber(em, rc);
              await em.flush();
              return { result: undefined, before, after: { ...refundAccountSnapshot(rc), trigger: 'retention' } };
            },
          });
          cleared += 1;
        } catch (error) {
          rethrowIfModuleDisabled(error);
          failed += 1;
          log.warn(
            { returnCaseId: id, error: error instanceof Error ? error.message : String(error) },
            'returns: an account number could not be cleared; the next pass retries',
          );
          await this.tellNotCleared(id, now, log);
        }
      }
      if (due.length < REFUND_ACCOUNT_BATCH_SIZE) return cleared;
    }
  }

  /**
   * The administrators hear of a number that could not be cleared, once per case: the time they were
   * told is kept on the case, outside the Command that failed. A bell that could not tell anybody — the
   * notifications switched off, nobody who may read returns, a failure — is tried again by the next pass.
   */
  private async tellNotCleared(id: string, now: Date, log: { warn(context: Record<string, unknown>, message: string): void }): Promise<void> {
    if (!this.deps.bell) return;
    try {
      const em = this.deps.emFactory();
      const rc = await em.findOne(ReturnCase, { id });
      if (!rc || rc.refundAccountClearFailureNotifiedAt) return;
      const told = await this.deps.bell.announceRefundAccountNotCleared({ id: rc.id, reference: caseReference(rc) });
      if (told.status !== 'recorded' || told.adminUserIds.length === 0) return;
      // command-coverage-ignore: that the administrators were told is a delivery record, not a change anybody made.
      await em.nativeUpdate(ReturnCase, { id }, { refundAccountClearFailureNotifiedAt: now });
    } catch (error) {
      rethrowIfModuleDisabled(error);
      log.warn(
        { returnCaseId: id, error: error instanceof Error ? error.message : String(error) },
        'returns: the administrators could not be told of an account number not cleared; the next pass retries',
      );
    }
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }
}

/**
 * The cases whose number no refund needs. A customer's who has an account: closed
 * {@link REFUND_ACCOUNT_RETENTION_DAYS} days ago, and the last refund of the case made as long ago.
 * One that a person sends is made when an operator confirms the payout, whatever its settlement says;
 * any other when it is issued. Until then the number stays.
 *
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout) — a customer's who deleted their account: as soon as nothing is left to
 * transfer, the 30 days counted from the payout alone, closed or not. Found by the case's state, not
 * by `personal_data_erased_at` being null, so a pass after the module was off finds them too.
 */
function expired(now: Date): WorkRows {
  const cutoff = new Date(now.getTime() - REFUND_ACCOUNT_RETENTION_DAYS * DAY_MS);
  return {
    from: `from "return_cases" c
      where c."refund_account_number" is not null
        and (
          (c."personal_data_erased_at" is null
            and c."closed_at" < ?
            and not exists (
              select 1 from "refunds" r
              where r."return_case_id" = c."id"
                and case when r."payout_due"
                  then r."paid_out_at" is null or r."paid_out_at" >= ?
                  else r."settlement_state" <> 'issued' or r."updated_at" >= ?
                end
                and not exists (
                  select 1 from "refunds" later
                  where later."return_case_id" = c."id" and later."attempt_no" > r."attempt_no"
                )
            ))
          or (c."personal_data_erased_at" is not null and not ${KEPT_FOR_PAYOUT_SQL})
        )`,
    params: [cutoff, cutoff, cutoff, keptForPayoutCutoff(now)],
  };
}

/** Why a case takes no refund account number now; `null` when it does. */
export type RefundAccountRefusal = 'not_consumer_withdrawal' | 'customer_erased' | 'case_closed' | 'no_refund_owed';

/**
 * Whether an operator may record or change the refund account number of a case (issue #905): on a
 * consumer's withdrawal whose customer has not deleted their account, while a refund is owed or can
 * still be owed — {@link refundMayStillBeOwed}, the rule the clearing keeps a number by. `closed`: the
 * case's status is terminal in the configured graph.
 */
export function refundAccountRefusal(
  rc: Pick<ReturnCase, 'consumerWithdrawal' | 'personalDataErasedAt' | 'resolutionType' | 'closedAt' | 'nothingOwed'>,
  closed: boolean,
  lastRefund: Pick<Refund, 'payoutDue' | 'paidOutAt'> | null,
): RefundAccountRefusal | null {
  if (rc.consumerWithdrawal !== true) return 'not_consumer_withdrawal';
  // Issue #905 — nobody adds or changes the number of a customer who deleted their account; the one
  // that is kept for a payout stays as the customer gave it.
  if (rc.personalDataErasedAt) return 'customer_erased';
  if (closed && rc.resolutionType !== 'refund') return 'case_closed';
  return refundMayStillBeOwed(rc, lastRefund) ? null : 'no_refund_owed';
}

const REFUSALS: Record<RefundAccountRefusal, () => HttpError> = {
  not_consumer_withdrawal: () => invalid('An account number is recorded only on a consumer withdrawal.', 'not_consumer_withdrawal'),
  customer_erased: () =>
    new HttpError(
      409,
      ERROR_CODES.INVALID_TRANSITION,
      'The customer deleted their account, so no account number can be added or changed on this case. You can still make the transfer and mark the refund as paid out without recording a number.',
      { code: 'customer_erased' },
    ),
  case_closed: () =>
    new HttpError(409, ERROR_CODES.INVALID_TRANSITION, 'This case is closed, so its account number can no longer change.', {
      code: 'case_closed',
    }),
  no_refund_owed: () =>
    new HttpError(
      409,
      ERROR_CODES.INVALID_TRANSITION,
      'No refund is owed on this case, or it has been paid out, so no account number can be added or changed. You can still delete the number on record.',
      { code: 'no_refund_owed' },
    ),
};

/** The last attempt of each case's refund. */
function lastRefundOf(refunds: readonly Refund[]): Map<string, Refund> {
  const last = new Map<string, Refund>();
  for (const refund of refunds) {
    const seen = last.get(refund.returnCaseId);
    if (!seen || refund.attemptNo > seen.attemptNo) last.set(refund.returnCaseId, refund);
  }
  return last;
}

/**
 * Issue #905 — the refunds of the cases, under lock, and the last attempt of each: a payout confirmed
 * or taken back meanwhile is waited for, and decided on once committed. Taken after the cases' own
 * lock, as a settlement takes it.
 */
export async function lockLastRefunds(em: EntityManager, caseIds: readonly string[]): Promise<Map<string, Refund>> {
  if (caseIds.length === 0) return new Map();
  return lastRefundOf(
    await em.find(Refund, { returnCaseId: { $in: [...caseIds] } }, { lockMode: LockMode.PESSIMISTIC_WRITE, disableIdentityMap: true }),
  );
}

/**
 * What a case's detail shows: the number masked, and the consent. `null` when there is neither. The
 * operator also reads until when the number of a customer who deleted their account is kept (issue
 * #905), from the case's last refund.
 */
export function refundAccountOf(rc: ReturnCase, opts: { customerView: boolean }, lastRefund: Refund | null = null): RefundAccountView | null {
  const rejected = rc.refundAccountRejected === true;
  if (!rc.refundAccountNumber && !rc.refundMethodConsentAt && !rejected) return null;
  const keptAfterErasure = !opts.customerView && rc.personalDataErasedAt != null && rc.refundAccountNumber != null;
  return {
    accountNumberMasked: rc.refundAccountNumber ? maskBankAccountNumber(rc.refundAccountNumber) : null,
    accountNumberRejected: rejected,
    ...(keptAfterErasure ? { keptAfterErasure: { until: erasedRefundAccountKeptUntil(lastRefund)?.toISOString() ?? null } } : {}),
    consent: rc.refundMethodConsentAt
      ? {
          at: rc.refundMethodConsentAt.toISOString(),
          source: rc.refundMethodConsentSource ?? 'operator_recorded',
          ...(opts.customerView
            ? {}
            : { note: rc.refundMethodConsentNote ?? '', byAdminUserId: rc.refundMethodConsentByAdminUserId ?? null }),
        }
      : null,
  };
}

/** What the consumer sent with the withdrawal, as the case keeps it. It never refuses. */
export function refundAccountFields(
  input: { accountNumber?: string | undefined; transferConsent?: boolean | undefined } | undefined,
  at: Date,
): Pick<ReturnCase, 'refundAccountNumber' | 'refundAccountRejected' | 'refundMethodConsentAt' | 'refundMethodConsentSource'> {
  const sent = input?.accountNumber?.trim() ?? '';
  const accountNumber = sent === '' ? null : normalizeBankAccountNumber(sent);
  const consented = input?.transferConsent === true;
  return {
    refundAccountNumber: accountNumber,
    refundAccountRejected: sent !== '' && accountNumber === null ? true : null,
    refundMethodConsentAt: consented ? at : null,
    refundMethodConsentSource: consented ? 'consumer_storefront' : null,
  };
}

/** Whether there is a number and a consent, when and through whom: never the number or the note. */
function refundAccountSnapshot(rc: ReturnCase): Record<string, unknown> {
  return {
    hasRefundAccount: Boolean(rc.refundAccountNumber),
    refundMethodConsentAt: rc.refundMethodConsentAt ? rc.refundMethodConsentAt.toISOString() : null,
    refundMethodConsentSource: rc.refundMethodConsentSource ?? null,
  };
}

export function clearConsent(rc: ReturnCase): void {
  rc.refundMethodConsentAt = null;
  rc.refundMethodConsentSource = null;
  rc.refundMethodConsentNote = null;
  rc.refundMethodConsentByAdminUserId = null;
}

/** The digest of the consumer's confirmation covers the number it was sent with, so both go. */
async function forgetNumber(em: EntityManager, rc: ReturnCase): Promise<void> {
  rc.refundAccountNumber = null;
  await em.nativeUpdate(ReturnWithdrawalStatement, { returnCaseId: rc.id }, { submissionDigest: null });
}

async function loadLocked(em: EntityManager, id: string): Promise<ReturnCase> {
  const rc = await em.findOne(ReturnCase, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
  if (!rc) throw caseNotFound();
  return rc;
}

function assertCaseId(id: string): void {
  if (!isUuidShape(id)) throw caseNotFound();
}

function caseNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
}

function invalid(message: string, code: string): HttpError {
  return new HttpError(422, ERROR_CODES.VALIDATION_FAILED, message, { code });
}
