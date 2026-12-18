import type { EntityManager } from '@mikro-orm/postgresql';
import { aggregateCommandSourceSchema } from '@endora-commerce/contracts';
import { invalidCallerSource } from '../../commands/caller-options.js';
import { AuditLogEntry } from './audit-log-entry.entity.js';
import type { AuditLogFacets, AuditLogFilter, AuditPort, RecordAuditInput } from '../ports/audit.js';
import { currentRequestMeta } from '../scope.js';

/**
 * Append-only audit log writer. Every sensitive operation (FR-084) calls `record()`
 * — price changes, permission changes, credit-limit adjustments, order-status changes
 * performed during Impersonation, etc.
 *
 * This service is deliberately narrow: it only appends rows. Queries are the concern
 * of the admin-panel audit viewer (US4 / T195).
 *
 * **The class is the host's implementation and not the platform's contract**
 * (D-160.10). {@link AuditPort} is what a module types on and what the kernel
 * barrel publishes; this file is reachable only by its relative path, which the
 * composition roots and the tests have and a packaged module does not. The
 * shapes it used to declare — `RecordAuditInput` and `AuditLogFilter` — moved to
 * the port beside the methods that take them, so the class cannot widen the
 * contract by growing a field.
 */

export class AuditLogService implements AuditPort {
  constructor(private readonly emFactory: () => EntityManager) {}

  async record(input: RecordAuditInput): Promise<AuditLogEntry> {
    const em = this.emFactory();
    const entry = this.build(em, input);
    await em.persist(entry).flush();
    return entry;
  }

  /**
   * Co-transactional audit writer (feature 054, Constitution Principle XIII).
   *
   * Persists the entry on the CALLER's transactional `em` with NO fork and NO
   * flush — the caller's `em.transactional(...)` commits it atomically with the
   * domain write, so the audit row and the write live or die together (FR-003).
   *
   * The {@link CommandBus} is its main caller. `CartAuditService` is the other
   * one (issue #152): a sweep lands a batch of audit rows beside the batch of
   * domain rows it is auditing, and one flush over one EntityManager is what
   * makes "the flip and its audit row commit together" true rather than
   * documented. `record()` is still what a service reaches for when it has one
   * row and no unit of work of its own to join.
   */
  recordWithin(em: EntityManager, input: RecordAuditInput): AuditLogEntry {
    const entry = this.build(em, input);
    em.persist(entry);
    return entry;
  }

  /**
   * The request id defaults to the request in flight when the caller names
   * none (issue #2502): every entry written in a request carries it, which is
   * what joins an entry to the request log. An explicit value, `null`
   * included, is kept. The IP address and user agent are never defaulted —
   * whether an entry records them is the writer's decision
   * (`specs/conventions/audit-state.md` §7).
   *
   * A `callerSource` is checked against `aggregateCommandSourceSchema`, as the
   * Command Bus checks `Command.callerSource` (issue #2672): a writer that
   * records directly gets the bus's `422 VALIDATION_FAILED` for a malformed
   * code, before anything is created or persisted. `null` names no caller.
   */
  private build(em: EntityManager, input: RecordAuditInput): AuditLogEntry {
    if (
      input.callerSource !== undefined &&
      input.callerSource !== null &&
      !aggregateCommandSourceSchema.safeParse(input.callerSource).success
    ) {
      throw invalidCallerSource();
    }
    const requestId = input.requestId !== undefined ? input.requestId : currentRequestMeta()?.requestId;
    return em.create(AuditLogEntry, {
      action: input.action,
      objectType: input.objectType,
      objectId: input.objectId,
      ...(input.actorAdminUserId !== undefined ? { actorAdminUserId: input.actorAdminUserId } : {}),
      ...(input.impersonatedCustomerAccountId !== undefined
        ? { impersonatedCustomerAccountId: input.impersonatedCustomerAccountId }
        : {}),
      ...(input.actorCustomerAccountId !== undefined
        ? { actorCustomerAccountId: input.actorCustomerAccountId }
        : {}),
      ...(input.callerSource !== undefined ? { callerSource: input.callerSource } : {}),
      ...(input.stateBefore !== undefined ? { stateBefore: input.stateBefore } : {}),
      ...(input.stateAfter !== undefined ? { stateAfter: input.stateAfter } : {}),
      ...(input.ipAddress !== undefined ? { ipAddress: input.ipAddress } : {}),
      ...(input.userAgent !== undefined ? { userAgent: input.userAgent } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
    });
  }

  async query(filter: AuditLogFilter = {}): Promise<AuditLogEntry[]> {
    const em = this.emFactory();
    const where: Record<string, unknown> = {};
    if (filter.actorAdminUserId) where['actorAdminUserId'] = filter.actorAdminUserId;
    if (filter.action) where['action'] = filter.action;
    if (filter.objectType) where['objectType'] = filter.objectType;
    if (filter.objectId) where['objectId'] = filter.objectId;
    if (filter.impersonatedCustomerAccountId) {
      where['impersonatedCustomerAccountId'] = filter.impersonatedCustomerAccountId;
    }
    if (filter.after) {
      const { actedAt, id } = filter.after;
      where['$or'] = [{ actedAt: { $lt: actedAt } }, { actedAt, id: { $lt: id } }];
    }
    return em.find(AuditLogEntry, where, {
      orderBy: { actedAt: 'desc', id: 'desc' },
      limit: Math.min(Math.max(filter.limit ?? 100, 1), 500),
    });
  }

  async queryFacets(): Promise<AuditLogFacets> {
    // A loose index scan: each step asks the `action` index for the next value
    // above the last one, so the cost is one probe per distinct action rather
    // than a read of every row. The object type is one row's per action, for
    // the reason the port states.
    const rows = (await this.emFactory()
      .getConnection()
      .execute(
        `with recursive actions(action) as (
           (select "action" from "audit_log_entries" order by "action" limit 1)
           union all
           select (select e."action" from "audit_log_entries" e
                    where e."action" > a."action" order by e."action" limit 1)
             from actions a where a."action" is not null
         )
         select a."action",
                (select e."object_type" from "audit_log_entries" e
                  where e."action" = a."action" limit 1) as "object_type"
           from actions a
          where a."action" is not null`,
      )) as Array<{ action: string; object_type: string | null }>;
    const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();
    return {
      actions: sorted(rows.map((row) => row.action)),
      objectTypes: sorted(rows.flatMap((row) => (row.object_type ? [row.object_type] : []))),
    };
  }

  /**
   * Every entry recorded under one action for a **set** of objects, oldest
   * first (issue #284).
   *
   * `query()` above answers for one object and caps the answer; this one
   * answers for a page. The difference is the whole reason it exists: its
   * caller is a list of orders asking who wrote each one's current status, and
   * `query()` per row is an N+1 across the page — the class of defect MR !822
   * spent a day pinning out of the catalogue listing.
   *
   * Deliberately **uncapped**. A `limit` over a set does not bound the work
   * evenly, it drops whichever objects sort last, and an object whose history
   * was silently truncated reads as an object with no history — a wrong answer
   * rather than a slow one. The population is bounded by the caller instead:
   * it passes the ids on one page.
   */
  async findByObjectIds(input: {
    action: string;
    objectType: string;
    objectIds: readonly string[];
  }): Promise<AuditLogEntry[]> {
    const objectIds = [...new Set(input.objectIds)];
    // No ids is no question, and an `$in: []` is still a round trip.
    if (objectIds.length === 0) return [];
    return this.emFactory().find(
      AuditLogEntry,
      { action: input.action, objectType: input.objectType, objectId: { $in: objectIds } },
      { orderBy: { actedAt: 'asc' } },
    );
  }
}
