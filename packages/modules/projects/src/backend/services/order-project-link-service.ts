import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type OrderReadPort } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { mergeWriteRefusal } from '@endora-commerce/platform/tenancy';
import type { ProjectOrderJoinOutcome } from '../entities/project-order-join.entity.js';
import type { LinkService } from './link-service.js';
import { anyRowExists } from './scheduled-work-probe.js';

/**
 * An order placed from a linked quote joins that quote's Project
 * (`specs/223-project-value-and-parties/` FR-018, research R-3, data-model
 * DM-1a, contracts/ports-and-events.md §4).
 *
 * Two halves, and only the second one decides anything:
 *
 * 1. **Noting** — the `order.created.v1` subscriber runs {@link noteOrder}: one
 *    insert into `project_order_joins`, only when the order's Organization is
 *    on a Project that has a linked quote, which most orders' is not. It reads
 *    nothing back, opens no scope and speaks to no Redis, and a failure is
 *    logged and swallowed: placing an order never waits for or fails on this.
 * 2. **Joining** — a scheduled pass takes the unsettled rows that are due, reads
 *    each order through `orders`' port, and asks which Project holds the quote
 *    the **order** names. That reference is written by `orders` alone, and only
 *    for the one order it vouches was placed from the quote, so a customer
 *    cannot point an order at a Project. The link itself is `LinkService.link`,
 *    with its checks unchanged: the order's Organization must be one of the
 *    Project's, and an order is in one Project at most.
 *
 * **Every row is settled once.** The link settles its row inside its own
 * transaction, and only if nobody did first; every other settling, and every
 * put-off, carries `where "settled_at" is null` — the put-off also the attempt
 * count it read — so of two passes on one row the slower changes nothing. A
 * link or unlink of the order by anybody else settles the row as `by_hand` in
 * that Command's transaction, so an order unlinked by hand never comes back.
 */

/** What an order joined from — the link's audited `joinedFrom`, a code. */
export type OrderJoinSource = 'quote_request';

/** The scheduled join found its row settled by somebody else: its link is rolled back. */
export class OrderJoinSettledElsewhereError extends Error {
  constructor(readonly orderId: string) {
    super('projects: an order join was settled by another caller first; this link is rolled back');
    this.name = 'OrderJoinSettledElsewhereError';
  }
}

/**
 * Settle an order's waiting row, if it has one that is unsettled — inside the
 * caller's transaction. Answers whether this call settled it.
 */
export async function settleOrderJoin(
  em: Pick<EntityManager, 'execute'>,
  orderId: string,
  outcome: ProjectOrderJoinOutcome,
): Promise<boolean> {
  const rows = (await em.execute(
    `update "project_order_joins" set "settled_at" = now(), "outcome" = ?
      where "order_id" = ? and "settled_at" is null returning "order_id"`,
    [outcome, orderId],
  )) as unknown[];
  return rows.length > 0;
}

/**
 * An order unlinked by hand: its row settled as `by_hand` (FR-018). Two
 * statements, inside the caller's transaction, after its Project lock — the row
 * is the last lock taken, as in the scheduled join's link:
 *
 * 1. a row already noted is settled **whatever its quote's state** — the quote
 *    may have been unlinked since, and linked again later, and the order must
 *    not come back then;
 * 2. an order not noted yet is **written settled**, so the subscriber's later
 *    insert, which does nothing on conflict, finds it decided. Written only for
 *    an order whose Organization is on a Project with a linked quote, the
 *    subscriber's own condition; any other order is never noted. Its own
 *    `on conflict` settles a row the subscriber inserted between the two.
 */
export async function settleOrderJoinByHand(
  em: Pick<EntityManager, 'execute'>,
  orderId: string,
  organizationId: string,
): Promise<void> {
  if (await settleOrderJoin(em, orderId, 'by_hand')) return;
  await em.execute(
    `insert into "project_order_joins" ("order_id", "settled_at", "outcome")
     select ?::uuid, now(), 'by_hand' where exists (
       select 1 from "project_links" l
         join "project_organizations" po on po."project_id" = l."project_id"
        where l."record_kind" = 'quote_request' and po."organization_id" = ?::uuid)
     on conflict ("order_id") do update set "settled_at" = now(), "outcome" = 'by_hand'
      where "project_order_joins"."settled_at" is null`,
    [orderId, organizationId],
  );
}

/** How long a failing row is tried for before it is given up. */
export const ORDER_JOIN_GIVE_UP_AFTER_MS = 7 * 24 * 60 * 60_000;

/** The wait after the 1st, 2nd and 3rd failed attempt; hourly after that. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
const RETRY_HOURLY_MS = 60 * 60_000;

/** The wait after the `attempts`-th failed attempt. */
export function orderJoinRetryDelayMs(attempts: number): number {
  return RETRY_DELAYS_MS[attempts - 1] ?? RETRY_HOURLY_MS;
}

/** Rows read per statement, and statements per pass — a pass is bounded. */
const BATCH_SIZE = 100;
const MAX_BATCHES = 10;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function readUuid(payload: unknown, key: string): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' && UUID.test(value) ? value : null;
}

interface JoinRow {
  order_id: string;
  attempts: number;
  created_at: Date | string;
}

type OrderRead = { organizationId: string; sourceQuoteRequestId: string | null };

export interface OrderJoinPassSummary {
  linked: number;
  settled: number;
  retried: number;
  givenUp: number;
}

export interface OrderProjectLinkServiceDeps {
  emFactory: () => EntityManager;
  /** `orders`' read port — binding, lazy. */
  orders: Pick<OrderReadPort, 'findByIds'>;
  links: Pick<LinkService, 'holderOf' | 'link'>;
  log: Pick<PlatformLogger, 'info' | 'error'>;
}

export class OrderProjectLinkService {
  constructor(private readonly deps: OrderProjectLinkServiceDeps) {}

  /**
   * The subscriber's one statement. Never throws: the order has committed, and
   * a failure here is logged with its id, to be linked by hand.
   */
  async noteOrder(payload: unknown): Promise<void> {
    const orderId = readUuid(payload, 'orderId');
    const organizationId = readUuid(payload, 'organizationId');
    if (orderId === null || organizationId === null) return;
    try {
      // command-coverage-ignore: bookkeeping of what may join, written by a subscriber after the order committed — no business state, no audit (research R-3).
      await this.deps.emFactory().execute(
        `insert into "project_order_joins" ("order_id")
         select ?::uuid where exists (
           select 1 from "project_links" l
             join "project_organizations" po on po."project_id" = l."project_id"
            where l."record_kind" = 'quote_request' and po."organization_id" = ?::uuid)
         on conflict do nothing`,
        [orderId, organizationId],
      );
    } catch (error) {
      this.deps.log.error(
        { orderId, organizationId, err: error },
        'projects: noting a placed order for joining its project failed; link it by hand',
      );
    }
  }

  /** Whether a pass has a due row — yes or no, asked outside any scope. */
  async hasWork(now: Date = new Date()): Promise<boolean> {
    return anyRowExists(this.deps.emFactory(), [
      { from: `from "project_order_joins" where "settled_at" is null and "next_attempt_at" <= ?`, params: [now] },
    ]);
  }

  /** One pass over the due rows, in the system scope. `now` is the clock. */
  async pass(now: Date = new Date()): Promise<OrderJoinPassSummary> {
    const summary: OrderJoinPassSummary = { linked: 0, settled: 0, retried: 0, givenUp: 0 };
    const seen: string[] = [];
    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const rows = (await this.deps.emFactory().execute(
        `select "order_id", "attempts", "created_at" from "project_order_joins"
          where "settled_at" is null and "next_attempt_at" <= ? and not ("order_id" = any(?::uuid[]))
          order by "next_attempt_at", "order_id" limit ${BATCH_SIZE}`,
        [now, `{${seen.join(',')}}`],
      )) as JoinRow[];
      if (rows.length === 0) break;
      seen.push(...rows.map((row) => row.order_id));

      let orders: Map<string, OrderRead>;
      try {
        const read = await this.deps.orders.findByIds(rows.map((row) => row.order_id));
        orders = new Map(read.map((order) => [order.id, order]));
      } catch (error) {
        rethrowIfModuleDisabled(error);
        for (const row of rows) await this.#putOff(row, now, { reason: 'order-read-failed', err: error }, summary);
        continue;
      }
      for (const row of rows) await this.#joinOne(row, orders.get(row.order_id) ?? null, now, summary);
    }
    return summary;
  }

  async #joinOne(row: JoinRow, order: OrderRead | null, now: Date, summary: OrderJoinPassSummary): Promise<void> {
    const orderId = row.order_id;
    // Committed before its event, so normally readable at once.
    if (order === null) return this.#putOff(row, now, { reason: 'order-not-readable' }, summary);
    const quoteRequestId = order.sourceQuoteRequestId;
    if (quoteRequestId === null) return this.#settle(orderId, 'no_source', {}, summary);

    let projectId: string | null = null;
    try {
      projectId = await this.deps.links.holderOf('quote_request', quoteRequestId);
      if (projectId === null) return this.#settle(orderId, 'no_project', { quoteRequestId }, summary);
      await this.deps.links.link(projectId, { kind: 'order', recordId: orderId }, {}, { from: 'quote_request' });
    } catch (error) {
      rethrowIfModuleDisabled(error);
      if (error instanceof OrderJoinSettledElsewhereError) return;
      if (error instanceof HttpError && error.code === ERROR_CODES.PROJECT_LINK_ORGANIZATION_MISMATCH) {
        // An Organization merge moves the order and the Project's Organizations
        // in separate steps: between them, or when the merge completed after
        // the refusal, the mismatch is the merge's, not real.
        if (projectId !== null && (await this.#mismatchFromMerge(projectId, order.organizationId))) {
          return this.#putOff(row, now, { reason: 'organization-merging', projectId, organizationId: order.organizationId }, summary);
        }
        return this.#settle(orderId, 'organization_mismatch', { projectId, organizationId: order.organizationId }, summary);
      }
      if (error instanceof HttpError && error.code === ERROR_CODES.PROJECT_RECORD_ALREADY_LINKED) {
        return this.#settle(orderId, 'already_linked', { projectId }, summary);
      }
      // A Project frozen by a merge, one gone since, any other failure: again later.
      return this.#putOff(row, now, { reason: 'link-failed', projectId, err: error }, summary);
    }
    summary.linked += 1;
    this.deps.log.info({ orderId, projectId, outcome: 'linked' }, 'projects: an order joined the project of its quote');
  }

  /**
   * Whether a refused link's mismatch may be an Organization merge's rather
   * than real, re-read after the refusal — then the row is put off, within the
   * seven days every retry is bounded by:
   *
   * - the order's Organization, as this pass read it, or one of the Project's
   *   is frozen by a merge in progress **or archived by a completed one** —
   *   any refusal of the process's freeze set, a map lookup;
   * - the order's Organization is **now** one of the Project's: the merge
   *   moved the Project's Organizations onto it after the refusal, and the
   *   next pass links it.
   *
   * Neither, and the mismatch is real: settled at once.
   */
  async #mismatchFromMerge(projectId: string, orderOrganizationId: string): Promise<boolean> {
    const merging = (id: string): boolean => mergeWriteRefusal('organization', id) !== null;
    if (merging(orderOrganizationId)) return true;
    const rows = (await this.deps.emFactory().execute(
      `select "organization_id" from "project_organizations" where "project_id" = ?`,
      [projectId],
    )) as Array<{ organization_id: string }>;
    return rows.some((row) => row.organization_id === orderOrganizationId || merging(row.organization_id));
  }

  async #settle(
    orderId: string,
    outcome: Exclude<ProjectOrderJoinOutcome, 'linked' | 'by_hand' | 'given_up'>,
    context: Record<string, unknown>,
    summary: OrderJoinPassSummary,
  ): Promise<void> {
    if (!(await settleOrderJoin(this.deps.emFactory(), orderId, outcome))) return;
    summary.settled += 1;
    this.deps.log.info({ orderId, outcome, ...context }, 'projects: an order did not join a project');
  }

  /**
   * A failed attempt: tried again later, or given up after seven days. Both
   * only where the row is still unsettled and at the attempt this pass read.
   */
  async #putOff(row: JoinRow, now: Date, context: Record<string, unknown>, summary: OrderJoinPassSummary): Promise<void> {
    const attempts = row.attempts + 1;
    const em = this.deps.emFactory();
    if (now.getTime() - new Date(row.created_at).getTime() >= ORDER_JOIN_GIVE_UP_AFTER_MS) {
      const given = (await em.execute(
        `update "project_order_joins" set "attempts" = ?, "settled_at" = ?, "outcome" = 'given_up'
          where "order_id" = ? and "settled_at" is null and "attempts" = ? returning "order_id"`,
        [attempts, now, row.order_id, row.attempts],
      )) as unknown[];
      if (given.length === 0) return;
      summary.givenUp += 1;
      this.deps.log.error(
        { orderId: row.order_id, attempts, outcome: 'given_up', ...context },
        'projects: an order could not join the project of its quote for 7 days; link it by hand',
      );
      return;
    }
    const retried = (await em.execute(
      `update "project_order_joins" set "attempts" = ?, "next_attempt_at" = ?
        where "order_id" = ? and "settled_at" is null and "attempts" = ? returning "order_id"`,
      [attempts, new Date(now.getTime() + orderJoinRetryDelayMs(attempts)), row.order_id, row.attempts],
    )) as unknown[];
    if (retried.length === 0) return;
    summary.retried += 1;
    this.deps.log.error(
      { orderId: row.order_id, attempts, ...context },
      'projects: an order could not join the project of its quote yet; tried again later',
    );
  }
}
