import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { orgConstraintFor } from '@endora-commerce/platform/tenancy';
import { ReturnStatus } from '../entities/return-status.entity.js';
import { ReturnStatusTransition } from '../entities/return-status-transition.entity.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { settlementUnfinished } from '../domain/settlement-decision.js';
import { returnStatusUsageQuery } from './return-status-usage.js';
import {
  DEDICATED_EMAIL_STATUSES,
  RETURN_STATUS_INITIAL,
  RETURN_STATUS_RESOLVED,
  ReturnStatusGraph,
  type ReturnStatusDef,
  type ReturnTransitionDef,
} from '../domain/return-status-graph.js';
import { settlesWithoutReceipt } from '../domain/settlement-source.js';

/**
 * ReturnStatusGraphService — feature 046 (US3).
 *
 * DB-backed loader + admin CRUD for the configurable RMA lifecycle. Builds an
 * immutable `ReturnStatusGraph` from `return_statuses` + `return_status_transitions`
 * and caches it in-process; every mutation invalidates the cache. Mirrors
 * `OrderStatusGraphService`.
 *
 * Every write is a Command (issue #2474, Constitution XIII): `return_status.create`,
 * `.update`, `.delete` and `.replace_transitions`, each recorded once by the Command
 * Bus in the write's own transaction. The graph is platform-global
 * (`@GlobalEntity`), so an entry may carry a status's `defaultName` (§5). The cache
 * is dropped once a write has committed, and after a refused one too.
 */
export class ReturnStatusGraphService {
  private cached: ReturnStatusGraph | null = null;

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly commandBus: Pick<CommandBus, 'run'>,
  ) {}

  /** Run one graph write and drop the cached graph, whichever way it ends. */
  async #write(
    action: string,
    objectId: string,
    run: (em: EntityManager) => Promise<{ before: Record<string, unknown> | null; after: Record<string, unknown> | null }>,
  ): Promise<void> {
    try {
      await this.commandBus.run<void>({
        action,
        objectType: OBJECT_TYPE,
        objectId,
        run: async ({ em }) => ({ result: undefined, ...(await run(em)) }),
      });
    } finally {
      this.invalidate();
    }
  }

  invalidate(): void {
    this.cached = null;
  }

  /** Build (or return cached) the validated graph. */
  async loadGraph(): Promise<ReturnStatusGraph> {
    if (this.cached) return this.cached;
    const em = this.emFactory();
    const [statuses, transitions] = await Promise.all([
      em.find(ReturnStatus, {}, { orderBy: { weight: 'asc' } }),
      em.find(ReturnStatusTransition, {}),
    ]);
    const graph = new ReturnStatusGraph(
      statuses.map(toStatusDef),
      transitions.map((t) => ({
        fromStatusCode: t.fromStatusCode,
        toStatusCode: t.toStatusCode,
        isSystem: t.isSystem,
      })),
    );
    this.cached = graph;
    return graph;
  }

  async hasStatus(code: string): Promise<boolean> {
    return (await this.loadGraph()).has(code);
  }

  /** The graph plus per-status `inUseCount` for the admin config view. */
  async listGraph(): Promise<{
    statuses: Array<ReturnStatusDef & { notifyCustomerOnEntry: boolean; inUseCount: number }>;
    transitions: ReturnTransitionDef[];
  }> {
    const graph = await this.loadGraph();
    const counts = await this.statusUsageCounts();
    return {
      statuses: graph.statuses.map((s) => ({
        ...s,
        notifyCustomerOnEntry: s.notifyCustomerOnEntry ?? false,
        inUseCount: counts.get(s.code) ?? 0,
      })),
      transitions: graph.transitions,
    };
  }

  private async statusUsageCounts(): Promise<Map<string, number>> {
    const em = this.emFactory();
    // Confined to the organizations the reader reaches: the statement is raw,
    // so the entity filter does not apply to it (`return-status-usage.ts`).
    const query = returnStatusUsageQuery(orgConstraintFor());
    if (query === null) return new Map();
    const rows = (await em.execute(query.sql, query.params)) as Array<{
      status: string;
      count: string;
    }>;
    return new Map(rows.map((r) => [r.status, Number(r.count)]));
  }

  async createStatus(input: {
    code: string;
    name: Record<string, string>;
    defaultName: string;
    isTerminal?: boolean | undefined;
    weight?: number | undefined;
    color?: string | undefined;
    notifyCustomerOnEntry?: boolean | undefined;
  }): Promise<void> {
    assertNotifiable(input.code, input.notifyCustomerOnEntry);
    await this.#write('return_status.create', input.code, async (em) => {
      const existing = await em.findOne(ReturnStatus, { code: input.code });
      if (existing) {
        // The status code is `statusCode`: `details.code` is the token slot (issue #625).
        throw new HttpError(409, ERROR_CODES.RETURN_STATUS_CODE_TAKEN, `Status "${input.code}" already exists.`, {
          statusCode: input.code,
        });
      }
      const status = em.create(ReturnStatus, {
        code: input.code,
        name: input.name,
        defaultName: input.defaultName,
        isInitial: false,
        isTerminal: input.isTerminal ?? false,
        isSystem: false,
        weight: input.weight ?? 100,
        color: input.color ?? '#64748b',
        notifyCustomerOnEntry: input.notifyCustomerOnEntry ?? false,
      });
      await em.persist(status).flush();
      return {
        before: null,
        after: { code: input.code, defaultName: input.defaultName, notifyCustomerOnEntry: status.notifyCustomerOnEntry },
      };
    });
  }

  async updateStatus(
    code: string,
    patch: {
      name?: Record<string, string> | undefined;
      defaultName?: string | undefined;
      isTerminal?: boolean | undefined;
      weight?: number | undefined;
      color?: string | undefined;
      notifyCustomerOnEntry?: boolean | undefined;
    },
  ): Promise<void> {
    assertNotifiable(code, patch.notifyCustomerOnEntry);
    await this.#write('return_status.update', code, async (em) => {
      const status = await em.findOne(ReturnStatus, { code });
      if (!status) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Status "${code}" not found.`);
      if (patch.name !== undefined) status.name = patch.name;
      if (patch.defaultName !== undefined) status.defaultName = patch.defaultName;
      if (patch.weight !== undefined) status.weight = patch.weight;
      if (patch.color !== undefined) status.color = patch.color;
      const notifyBefore = status.notifyCustomerOnEntry;
      if (patch.notifyCustomerOnEntry !== undefined) status.notifyCustomerOnEntry = patch.notifyCustomerOnEntry;
      if (patch.isTerminal !== undefined && patch.isTerminal !== status.isTerminal) {
        if (patch.isTerminal) {
          const outgoing = await em.count(ReturnStatusTransition, { fromStatusCode: code });
          if (outgoing > 0) {
            throw new HttpError(
              409,
              ERROR_CODES.RETURN_STATUS_TERMINAL_HAS_TRANSITIONS,
              `Cannot mark "${code}" terminal while it has outgoing transitions.`,
              { code: 'mark_terminal', statusCode: code, outgoingCount: outgoing },
            );
          }
        }
        status.isTerminal = patch.isTerminal;
      }
      await em.flush();
      return {
        before: { notifyCustomerOnEntry: notifyBefore },
        after: {
          defaultName: status.defaultName,
          weight: status.weight,
          color: status.color,
          isTerminal: status.isTerminal,
          notifyCustomerOnEntry: status.notifyCustomerOnEntry,
        },
      };
    });
  }

  async deleteStatus(code: string): Promise<void> {
    await this.#write('return_status.delete', code, async (em) => {
      const status = await em.findOne(ReturnStatus, { code });
      if (!status) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Status "${code}" not found.`);
      if (code === RETURN_STATUS_INITIAL || status.isInitial) {
        throw new HttpError(409, ERROR_CODES.RETURN_STATUS_NOT_DELETABLE, 'The initial status cannot be deleted.', {
          code: 'initial',
          statusCode: code,
        });
      }
      const inUse = await em.count(ReturnCase, { statusCode: code });
      if (inUse > 0) {
        throw new HttpError(
          409,
          ERROR_CODES.RETURN_STATUS_IN_USE,
          `Cannot delete status "${code}" while ${inUse} case(s) use it.`,
          { statusCode: code, caseCount: inUse },
        );
      }
      // Issue #2903 — nor may the status such a settlement ends in be deleted.
      if (code === RETURN_STATUS_RESOLVED) {
        await lockReturnWorkflow(em, 'write');
        const waiting = await em.findOne(ReturnCase, { settlementDecidedAt: { $ne: null } }, EVERY_CASE);
        if (waiting) throw settlementUnfinished(waiting);
      }
      const edges = await em.find(ReturnStatusTransition, {
        $or: [{ fromStatusCode: code }, { toStatusCode: code }],
      });
      const before = { code, defaultName: status.defaultName };
      await em.remove(edges).remove(status).flush();
      return { before, after: null };
    });
  }

  /**
   * Replace the full transition set (PUT semantics). Validates every pair
   * against the current statuses and the no-edge-from-terminal invariant, then
   * swaps the persisted rows.
   */
  async replaceTransitions(
    pairs: Array<{ fromStatusCode: string; toStatusCode: string }>,
  ): Promise<void> {
    // Judged against the graph before the Command: a refusal writes and records nothing.
    const graph = await this.loadGraph();
    for (const edge of pairs) {
      if (!graph.has(edge.fromStatusCode) || !graph.has(edge.toStatusCode)) {
        throw new HttpError(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          `Transition references an unknown status: ${edge.fromStatusCode} → ${edge.toStatusCode}.`,
        );
      }
      if (graph.isTerminal(edge.fromStatusCode)) {
        throw new HttpError(
          422,
          ERROR_CODES.RETURN_STATUS_TERMINAL_HAS_TRANSITIONS,
          `Terminal status "${edge.fromStatusCode}" cannot have outgoing transitions.`,
          { code: 'add_transition', statusCode: edge.fromStatusCode, toStatusCode: edge.toStatusCode },
        );
      }
    }
    await this.#write('return_status.replace_transitions', 'graph', async (em) => {
      // Issue #2903 — a settlement started and not finished ends in `resolved`,
      // so the way there stays until it is. Issue #3824 — a withdrawal no goods
      // are expected for has its way without an edge.
      await lockReturnWorkflow(em, 'write');
      const waiting = (await em.find(ReturnCase, { settlementDecidedAt: { $ne: null } }, EVERY_CASE)).find(
        (rc) =>
          !settlesWithoutReceipt(rc, graph) &&
          !pairs.some((e) => e.fromStatusCode === rc.statusCode && e.toStatusCode === RETURN_STATUS_RESOLVED),
      );
      if (waiting) throw settlementUnfinished(waiting);
      const existing = await em.find(ReturnStatusTransition, {});
      await em.remove(existing).flush();
      const seen = new Set<string>();
      for (const edge of pairs) {
        const key = `${edge.fromStatusCode} ${edge.toStatusCode}`;
        if (seen.has(key) || edge.fromStatusCode === edge.toStatusCode) continue;
        seen.add(key);
        em.persist(
          em.create(ReturnStatusTransition, {
            fromStatusCode: edge.fromStatusCode,
            toStatusCode: edge.toStatusCode,
            isSystem: false,
          }),
        );
      }
      await em.flush();
      return { before: null, after: { count: seen.size } };
    });
  }
}

const OBJECT_TYPE = 'return_status';

/**
 * Holds the workflow until the end of the transaction (issue #2903): a change to
 * it (`write`) waits for every settlement being decided (`read`) and the other
 * way round, so neither judges the other's state while it is being written.
 */
export async function lockReturnWorkflow(em: EntityManager, mode: 'read' | 'write'): Promise<void> {
  await em.execute(`select pg_advisory_xact_lock${mode === 'read' ? '_shared' : ''}(hashtext('returns.workflow'))`);
}

/** The workflow is every Organization's, so a change to it is judged by every case, whoever the operator reaches. */
const EVERY_CASE = { filters: { org: false } } as const;

/**
 * `authorized` and `rejected` send their dedicated e-mail, so a status e-mail on
 * them would be a second one for the same transition (FR-A32): the write refuses
 * the flag there rather than storing one that never acts.
 */
function assertNotifiable(code: string, notify: boolean | undefined): void {
  if (notify === true && DEDICATED_EMAIL_STATUSES.has(code)) {
    throw new HttpError(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      `"${code}" sends its own e-mail to the customer; it cannot also send the status e-mail.`,
      { code: 'dedicated_email_status' },
    );
  }
}

function toStatusDef(s: ReturnStatus): ReturnStatusDef {
  return {
    code: s.code,
    name: s.name,
    defaultName: s.defaultName,
    isInitial: s.isInitial,
    isTerminal: s.isTerminal,
    isSystem: s.isSystem,
    weight: s.weight,
    color: s.color,
    notifyCustomerOnEntry: s.notifyCustomerOnEntry,
  };
}
