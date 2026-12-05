import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  ORGANIZATION_JOIN_REQUEST_OPEN_STATES,
  isUuidShape,
  type CustomerAccountReadPort,
  type JoinRequestPlacementList,
  type MembershipPort,
  type OrganizationJoinRequestPort,
  type OrganizationJoinRequestView,
} from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { makeApproveJoinRequestCommand } from '../commands/join-request-approve.command.js';
import { makeCreateJoinRequestCommand, type CreateJoinRequestDeps } from '../commands/join-request-create.command.js';
import { joinRequestNotFound, toJoinRequestView, type JoinRequestOutcome } from '../commands/join-request-support.js';
import {
  makeEraseJoinRequestTextsCommand,
  makeExpireJoinRequestCommand,
  makeRejectJoinRequestCommand,
  makeSubmitJoinRequestCommand,
  makeWithdrawJoinRequestCommand,
} from '../commands/join-request-transitions.command.js';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { joinRequestDeciderOf, type JoinRequestPlacementService } from './join-request-placement.js';

/**
 * The join requests' server-side surface (`specs/191-membership-join-requests/`
 * `contracts/join-requests.md` §2, §5, §6): `organizationJoinRequestPort`, the
 * two subscribers of R-19 and the expiry sweep of R-18. Every write is one
 * Command on the bus with the ambient actor; no permission is checked here.
 */
export const JOIN_REQUEST_EXPIRY_SCOPE_REASON = 'organizations: expire overdue join requests';
export const JOIN_REQUEST_SUBSCRIBER_SCOPE_REASON = 'organizations: follow a join request’s registrant';
export const JOIN_REQUEST_ERASURE_RECONCILE_SCOPE_REASON = 'organizations: erase the join-request texts of anonymised accounts';
/** One page of the erasure reconciliation's keyset walk (#2242). */
export const JOIN_REQUEST_RECONCILE_PAGE_SIZE = 200;
/** How many failed account ids the reconciliation's end-of-pass warning names. */
export const JOIN_REQUEST_RECONCILE_REPORTED_FAILURES = 5;
export const JOIN_REQUEST_EXPIRY_BATCH_SIZE = 200;

export interface JoinRequestServiceDeps extends CreateJoinRequestDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: () => { run<T>(command: Command<T>): Promise<T> };
  readonly accounts: () => Pick<CustomerAccountReadPort, 'findById' | 'findByIds'>;
  /**
   * The erasure grant of `organization.join_request.erase_texts`
   * (`specs/189-command-middleware/` D-296.13), which this module's
   * `registerModule` received from `ctx.erasureGrant`; the anonymisation
   * subscriber's Commands carry it.
   */
  readonly erasure: ErasureGrant;
  readonly membership: () => Pick<MembershipPort, 'changeCommand'>;
  readonly placements: JoinRequestPlacementService;
  readonly batchSize?: number;
  /** How many account ids one page of the erasure reconciliation reads (#2242). */
  readonly reconcilePageSize?: number;
  /** Where the reconciliation reports the accounts a pass left unerased (#2242). */
  readonly log: Pick<PlatformLogger, 'warn'>;
}

export interface JoinRequestExpiryResult {
  readonly expiredCount: number;
  readonly skippedCount: number;
}

export class JoinRequestService implements OrganizationJoinRequestPort {
  constructor(private readonly deps: JoinRequestServiceDeps) {}

  async #run(command: Command<JoinRequestOutcome>): Promise<OrganizationJoinRequestView> {
    return (await this.deps.commandBus().run(command)).view;
  }

  async requestToJoin(input: { customerAccountId: string; organizationId: string; note?: string | null }): Promise<OrganizationJoinRequestView> {
    const account = isUuidShape(input.customerAccountId) ? await this.deps.accounts().findById(input.customerAccountId) : null;
    if (!account) throw new HttpError(404, ERROR_CODES.CUSTOMER_NOT_FOUND, 'Customer not found.');
    return this.#run(makeCreateJoinRequestCommand(this.deps, { account, organizationId: input.organizationId, note: input.note ?? null }));
  }

  async approve(input: {
    requestId: string;
    placementOrganizationId?: string;
    organizationRoleId?: string;
    expectedVersion?: number;
  }): Promise<OrganizationJoinRequestView> {
    return this.#run(makeApproveJoinRequestCommand(this.deps, input));
  }

  async listPlacements(input: { requestId: string; q?: string; limit?: number }): Promise<JoinRequestPlacementList> {
    const em = this.deps.emFactory();
    const request = isUuidShape(input.requestId) ? await em.findOne(OrganizationJoinRequest, { id: input.requestId }) : null;
    if (!request) throw joinRequestNotFound();
    return this.deps.placements.list(em, request, joinRequestDeciderOf({ actorAdminUserId: null }), { q: input.q, limit: input.limit });
  }

  async reject(input: { requestId: string; reason?: string | null; expectedVersion?: number }): Promise<OrganizationJoinRequestView> {
    return this.#run(makeRejectJoinRequestCommand(input));
  }

  async withdraw(input: { requestId: string; expectedVersion?: number }): Promise<OrganizationJoinRequestView> {
    return this.#run(makeWithdrawJoinRequestCommand(input));
  }

  /**
   * Research R-11 — the registrant confirmed their address: their request
   * awaiting confirmation, if any, is submitted and routed, as a **child** of
   * the verification's `organization.email_verified` (issue #2128) — on its
   * `em`, through its `run`, so the submit commits or rolls back with the
   * stamp and the token. The waiting request is read under a row lock, so a
   * withdrawal or an expiry racing it has either committed — and the request
   * is no longer waiting, so nothing is submitted — or waits for this one.
   * Runs under a system scope narrowed to that one account's row: the
   * verification is anonymous, and the request is the target's record (R-13).
   */
  async submitOpenWithin(ctx: { readonly em: EntityManager; readonly run: <T>(command: Command<T>) => Promise<T> }, customerAccountId: string): Promise<void> {
    if (!isUuidShape(customerAccountId)) return;
    await withSystemScope(JOIN_REQUEST_SUBSCRIBER_SCOPE_REASON, async () => {
      const row = await ctx.em.findOne(
        OrganizationJoinRequest,
        { customerAccountId, state: 'awaiting_email_confirmation' },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (!row) return;
      await ctx.run(makeSubmitJoinRequestCommand(this.deps, { requestId: row.id }));
    });
  }

  async findOpenForAccount(customerAccountId: string): Promise<OrganizationJoinRequestView | null> {
    if (!isUuidShape(customerAccountId)) return null;
    const row = await this.deps.emFactory().findOne(OrganizationJoinRequest, {
      customerAccountId,
      state: { $in: [...ORGANIZATION_JOIN_REQUEST_OPEN_STATES] },
    });
    return row ? toJoinRequestView(row) : null;
  }

  // --- subscribers (R-19) ---------------------------------------------------------

  /** `customer_account.anonymized.v1`: the person's free texts go with them. */
  async onAccountAnonymized(customerAccountId: string): Promise<void> {
    if (!isUuidShape(customerAccountId)) return;
    await withSystemScope(JOIN_REQUEST_SUBSCRIBER_SCOPE_REASON, async () => {
      await this.#eraseTextsOf(customerAccountId);
    });
  }

  /**
   * Issue #2242 — the reconciliation of the subscriber above, for a caller
   * that already entered the system scope (the daily job). The subscriber runs
   * once; a run a hold refused, a failure, or a module that was off when the
   * event went out left the texts behind. This walks, in keyset pages, every
   * account that still holds a text, asks the account port which of them are
   * anonymised, and erases those, with the same grant. A refused or failed
   * erasure is caught per account and the walk goes on, so one account whose
   * erasure always fails cannot hold back every account after it; the pass
   * ends with one warning naming how many failed and the first few, and the
   * next pass retries them. The module's absence is rethrown. Answers how many
   * requests it erased.
   */
  async reconcileErasuresInScope(): Promise<number> {
    const pageSize = this.deps.reconcilePageSize ?? JOIN_REQUEST_RECONCILE_PAGE_SIZE;
    let erased = 0;
    let after: string | null = null;
    const failedAccountIds: string[] = [];
    let failedCount = 0;
    let firstError: string | null = null;
    for (;;) {
      const page = await this.#textHolders(after, pageSize);
      if (page.length === 0) break;
      after = page[page.length - 1]!;
      const known = await this.deps.accounts().findByIds(page);
      const anonymised = new Set(known.filter((account) => account.anonymizedAt != null).map((account) => account.id));
      for (const id of page) {
        if (!anonymised.has(id)) continue;
        try {
          erased += await this.#eraseTextsOf(id);
        } catch (error) {
          rethrowIfModuleDisabled(error);
          failedCount += 1;
          if (failedAccountIds.length < JOIN_REQUEST_RECONCILE_REPORTED_FAILURES) failedAccountIds.push(id);
          firstError ??= error instanceof Error ? error.message : String(error);
        }
      }
      if (page.length < pageSize) break;
    }
    if (failedCount > 0) {
      this.deps.log.warn(
        { failedCount, failedAccountIds, error: firstError },
        'organizations: the join-request erasure reconciliation left accounts unerased; the next pass retries them',
      );
    }
    return erased;
  }

  /** One Command per request of the account; answers how many erased a text. */
  async #eraseTextsOf(customerAccountId: string): Promise<number> {
    const rows = await this.deps.emFactory().find(OrganizationJoinRequest, { customerAccountId }, { fields: ['id'] });
    let erased = 0;
    for (const row of rows) {
      const result = await this.deps.commandBus().run(makeEraseJoinRequestTextsCommand({ requestId: row.id, erasure: this.deps.erasure }));
      if (result.erased) erased += 1;
    }
    return erased;
  }

  /** The next page of distinct account ids after `after` whose requests still hold a text. */
  async #textHolders(after: string | null, limit: number): Promise<string[]> {
    const rows = await this.deps.emFactory().execute<Array<{ id: string }>>(
      `select distinct "customer_account_id" as "id" from "organization_join_requests"
        where ("note" is not null or "rejection_reason" is not null or "requested_name" is not null)
          and (?::uuid is null or "customer_account_id" > ?::uuid)
        order by 1 limit ?`,
      [after, after, limit],
    );
    return rows.map((row) => row.id);
  }

  /**
   * `customer_account.organization_changed.v1` by any path but an approval:
   * the account's open request is withdrawn, as the system, so it cannot be
   * approved into a second move (FR-047).
   */
  async onAccountMoved(payload: { readonly customerAccountId?: unknown; readonly source?: unknown }): Promise<void> {
    if (payload.source === 'join_request' || typeof payload.customerAccountId !== 'string') return;
    const customerAccountId = payload.customerAccountId;
    await withSystemScope(JOIN_REQUEST_SUBSCRIBER_SCOPE_REASON, async () => {
      const open = await this.findOpenForAccount(customerAccountId);
      if (open) await this.deps.commandBus().run(makeWithdrawJoinRequestCommand({ requestId: open.id }));
    });
  }

  // --- expiry (R-18) -----------------------------------------------------------------

  /** The `exists` probe, run with no scope before the sweep enters one. */
  async hasExpirable(now: Date = new Date()): Promise<boolean> {
    const [row] = await this.deps
      .emFactory()
      .execute<Array<{ due: boolean }>>(
        `select exists (select 1 from "organization_join_requests" where "state" in ('awaiting_email_confirmation', 'pending') and "expires_at" <= ?) as "due"`,
        [now],
      );
    return row?.due === true;
  }

  /** One batch, for a caller that already entered the system scope; a lost race is skipped. */
  async sweepInScope(now: Date = new Date()): Promise<JoinRequestExpiryResult> {
    const due = await this.deps.emFactory().find(
      OrganizationJoinRequest,
      { state: { $in: [...ORGANIZATION_JOIN_REQUEST_OPEN_STATES] }, expiresAt: { $lte: now } },
      { orderBy: { expiresAt: 'asc', id: 'asc' }, limit: this.deps.batchSize ?? JOIN_REQUEST_EXPIRY_BATCH_SIZE, fields: ['id'] },
    );
    let expiredCount = 0;
    let skippedCount = 0;
    for (const request of due) {
      try {
        await this.deps.commandBus().run(makeExpireJoinRequestCommand({ requestId: request.id, now }));
        expiredCount += 1;
      } catch (error) {
        // A request decided or withdrawn since the batch was read: the sweep's
        // narrow tolerance, never a module's absence.
        rethrowIfModuleDisabled(error);
        if ((error as { code?: unknown }).code !== ERROR_CODES.ORGANIZATION_JOIN_REQUEST_DECIDED) throw error;
        skippedCount += 1;
      }
    }
    return { expiredCount, skippedCount };
  }
}
