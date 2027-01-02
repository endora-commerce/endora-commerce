import { ForeignKeyConstraintViolationException, LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type CreateOpportunityStatusRequest,
  type ReorderOpportunityStatusesRequest,
  type SetOpportunityTransitionsRequest,
  type SetOrderStatusMappingsRequest,
  type SetQuoteTriggerMappingsRequest,
  type SetValueCountingStatusesRequest,
  type UpdateOpportunityStatusRequest,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  OpportunityWorkflowConfigError,
  type OpportunityWorkflowRule,
} from '../domain/opportunity-status-graph.js';
import { CrmOpportunityStatus } from '../entities/crm-opportunity-status.entity.js';
import { CrmOpportunityStatusTransition } from '../entities/crm-opportunity-status-transition.entity.js';
import { CrmOrderStatusMapping } from '../entities/crm-order-status-mapping.entity.js';
import { CrmQuoteTriggerMapping } from '../entities/crm-quote-trigger-mapping.entity.js';
import { CrmValueCountingStatus } from '../entities/crm-value-counting-status.entity.js';
import { REORDER_WEIGHT_STEP, assertCompleteOrder } from './status-reorder.js';
import { lockCrmWorkflow } from './workflow-lock.js';
import type { WorkflowReadService } from './workflow-read-service.js';

type AuditState = Record<string, unknown> | null;

interface ConfigWrite {
  before: AuditState;
  after: AuditState;
}

/** 422 `CRM_WORKFLOW_INVALID`, naming the rule both where the contract reads it and as the refusal token. */
function workflowInvalid(rule: OpportunityWorkflowRule, message: string): HttpError {
  return new HttpError(422, ERROR_CODES.CRM_WORKFLOW_INVALID, message, { rule, code: rule });
}

const TRIGGER_MAPPING_STATUS_FK = 'crm_quote_trigger_mappings_status_fk';

/**
 * Whether an error is the stage foreign key of `crm_quote_trigger_mappings` — a stage deleted
 * after the mapping set read it. MikroORM wraps the driver's error and copies its fields; the
 * constraint name is read from it, else from what it wraps.
 */
function isTriggerMappingStageGone(error: unknown): boolean {
  if (!(error instanceof ForeignKeyConstraintViolationException) && (error as { code?: unknown } | null)?.code !== '23503') {
    return false;
  }
  const named = (e: unknown): boolean => (e as { constraint?: unknown } | null | undefined)?.constraint === TRIGGER_MAPPING_STATUS_FK;
  const e = error as { cause?: unknown; previous?: unknown };
  return named(error) || named(e.cause) || named(e.previous);
}

/**
 * `specs/209-quote-led-crm/` FR-056, research R-15 — a stage of kind `closed` (neither won nor
 * lost) is offered only in quote-led mode; an existing one keeps working. With the mode off,
 * creating such a stage or changing a kind to it is refused.
 */
function closedKindNotOffered(code: string): HttpError {
  return workflowInvalid(
    'closed_kind_not_offered',
    `The status "${code}" cannot close an opportunity neither won nor lost while quote-led mode is off.`,
  );
}

/**
 * `specs/224-crm-stalled-opportunities/` FR-010, FR-014 — an idle threshold and a win
 * probability belong to an open status only; the database refuses them too.
 */
function stallThresholdNotOpen(code: string): HttpError {
  return workflowInvalid(
    'stall_threshold_not_open',
    `Only an open status can have an alert threshold or a win probability; "${code}" is not open.`,
  );
}

/**
 * The idle threshold and the win probability a write leaves on `status`, whose kind is already
 * the resulting one: refused on a status that is not open, cleared when the kind moves away
 * from open (FR-013), and the moment the threshold took its value moved only when it changes
 * (FR-012).
 */
function applyStallSettings(
  status: CrmOpportunityStatus,
  patch: { stallThresholdDays?: number | null | undefined; winProbability?: number | null | undefined },
  now: Date,
): void {
  if (status.kind !== 'open') {
    if ((patch.stallThresholdDays ?? null) !== null || (patch.winProbability ?? null) !== null) {
      throw stallThresholdNotOpen(status.code);
    }
    status.stallThresholdDays = null;
    status.stallThresholdSetAt = null;
    status.winProbability = null;
    return;
  }
  if (patch.stallThresholdDays !== undefined && patch.stallThresholdDays !== (status.stallThresholdDays ?? null)) {
    status.stallThresholdDays = patch.stallThresholdDays;
    status.stallThresholdSetAt = patch.stallThresholdDays === null ? null : now;
  }
  if (patch.winProbability !== undefined) status.winProbability = patch.winProbability;
}

function statusNotFound(code: string): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, `Opportunity status "${code}" not found.`);
}

function snapshot(status: CrmOpportunityStatus): Record<string, unknown> {
  return {
    code: status.code,
    name: status.name,
    defaultName: status.defaultName,
    kind: status.kind,
    isInitial: status.isInitial,
    weight: status.weight,
    color: status.color,
    // `specs/224-crm-stalled-opportunities/` — configuration values (audit-state.md §5). The
    // moment the threshold took its value is derived bookkeeping and stays out (§7).
    stallThresholdDays: status.stallThresholdDays ?? null,
    winProbability: status.winProbability ?? null,
  };
}

/**
 * Writes to the Opportunity workflow configuration: statuses, transitions and
 * the Order-status mappings (`contracts/admin-api.md` §4).
 *
 * **Every write is one Command** (Constitution XIII), so its audit entry is
 * co-transactional with it, and **every write re-validates the whole workflow
 * before it commits**: the change is flushed, the graph is read back on the
 * same transaction and held to its structural rules, and a broken rule rolls
 * the whole Command back as 422 `CRM_WORKFLOW_INVALID` naming the rule. The
 * writes take turns (`workflow-lock.ts`), so each is checked against what the
 * others left. So no sequence of calls can leave a workflow without a start status, or without a
 * way to close an Opportunity as won or as lost.
 */
export class WorkflowConfigService {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly workflowRead: WorkflowReadService,
    /**
     * Asks for every computed Opportunity to be recalculated. It only
     * enqueues: the work is a queue consumer's (Constitution X), never this
     * request's.
     */
    private readonly requestValueRecalculation: () => Promise<unknown> = async () => undefined,
    /** Whether quote-led mode is on (`specs/209-quote-led-crm/` FR-056); absent means off. */
    private readonly quoteLed: { modeOn(): Promise<boolean> } | null = null,
  ) {}

  /** Refuses a move into the `closed` kind unless quote-led mode is on. */
  async #offerClosedKind(code: string): Promise<void> {
    if (!(await this.quoteLed?.modeOn())) throw closedKindNotOffered(code);
  }

  /**
   * One audited configuration write. `write` performs the change on the
   * Command's EntityManager; the workflow is validated afterwards, on the same
   * transaction.
   */
  async #configure(
    command: { action: string; objectType: string; objectId: string },
    write: (em: EntityManager) => Promise<ConfigWrite>,
  ): Promise<void> {
    await this.commandBus.run({
      ...command,
      run: async ({ em }) => {
        await lockCrmWorkflow(em);
        const { before, after } = await write(em);
        await em.flush();
        await this.#assertValid(em);
        return { result: undefined, before, after };
      },
    });
  }

  async #assertValid(em: EntityManager): Promise<void> {
    const graph = await this.workflowRead.loadGraph(em);
    try {
      graph.assertValid();
    } catch (error) {
      if (error instanceof OpportunityWorkflowConfigError) {
        throw workflowInvalid(error.rule, error.message);
      }
      throw error;
    }
  }

  /**
   * Opportunities in a status, across **every** Organization. A raw statement
   * on purpose: `CrmOpportunity` is organization-scoped, so a count through the
   * entity would answer for the caller's tenant only, and a configuration
   * change is platform-wide — a status other tenants' Opportunities are in is
   * in use whoever asks.
   */
  async #inUseCount(em: EntityManager, code: string): Promise<number> {
    const rows = (await em.execute(
      'select count(*)::int as n from "crm_opportunities" where "status_code" = ?',
      [code],
    )) as Array<{ n: number }>;
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * Move the initial flag onto `target`. Two flushes: the partial unique index
   * allows one initial row at any instant, so the old flag is cleared before
   * the new one is set.
   */
  async #moveInitialFlag(em: EntityManager, target: CrmOpportunityStatus): Promise<string | null> {
    const current = await em.findOne(CrmOpportunityStatus, { isInitial: true });
    if (current && current.id !== target.id) {
      current.isInitial = false;
      await em.flush();
    }
    target.isInitial = true;
    return current && current.id !== target.id ? current.code : null;
  }

  async createStatus(input: CreateOpportunityStatusRequest): Promise<void> {
    await this.#configure(
      { action: 'crm.status.create', objectType: 'crm_opportunity_status', objectId: input.code },
      async (em) => {
        if (await em.findOne(CrmOpportunityStatus, { code: input.code })) {
          throw new HttpError(
            409,
            ERROR_CODES.CRM_STATUS_CODE_TAKEN,
            `An opportunity status with the code "${input.code}" already exists.`,
            { statusCode: input.code },
          );
        }
        if (input.kind === 'closed') await this.#offerClosedKind(input.code);
        if (input.isInitial && input.kind !== 'open') {
          throw workflowInvalid(
            'initial_must_be_open',
            `The initial status "${input.code}" must be an open status.`,
          );
        }
        const status = em.create(CrmOpportunityStatus, {
          code: input.code,
          name: input.name ?? {},
          defaultName: input.defaultName,
          kind: input.kind,
          isInitial: false,
          ...(input.weight !== undefined ? { weight: input.weight } : {}),
          ...(input.color !== undefined ? { color: input.color } : {}),
        });
        applyStallSettings(status, input, new Date());
        let previousInitial: string | null = null;
        if (input.isInitial) {
          await em.flush();
          previousInitial = await this.#moveInitialFlag(em, status);
        }
        return {
          before: previousInitial ? { initialStatusCode: previousInitial } : null,
          after: snapshot(status),
        };
      },
    );
  }

  async updateStatus(code: string, patch: UpdateOpportunityStatusRequest): Promise<void> {
    const fields = Object.keys(patch).filter(
      (key) => patch[key as keyof UpdateOpportunityStatusRequest] !== undefined,
    );
    // Moving the start status is its own audited act when it is all the request asks for; so is
    // setting the idle threshold (`specs/224-crm-stalled-opportunities/` FR-011).
    const onlyInitial = fields.length === 1 && fields[0] === 'isInitial' && patch.isInitial === true;
    const onlyThreshold = fields.length === 1 && fields[0] === 'stallThresholdDays';
    await this.#configure(
      {
        action: onlyInitial
          ? 'crm.status.set_initial'
          : onlyThreshold
            ? 'crm.status.set_stall_threshold'
            : 'crm.status.update',
        objectType: 'crm_opportunity_status',
        objectId: code,
      },
      async (em) => {
        // Locked before the count below: a transition (or a creation) into this
        // status holds the row shared until it commits, so this waits for it
        // and then counts what it wrote (research N-R12).
        const status = await em.findOne(CrmOpportunityStatus, { code }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!status) throw statusNotFound(code);
        const before = snapshot(status);

        if (patch.name !== undefined) status.name = patch.name;
        if (patch.defaultName !== undefined) status.defaultName = patch.defaultName;
        if (patch.weight !== undefined) status.weight = patch.weight;
        if (patch.color !== undefined) status.color = patch.color;

        // A status already `closed` may keep its kind; only moving into it is refused, and only with the mode off.
        if (patch.kind === 'closed' && status.kind !== 'closed') await this.#offerClosedKind(code);
        if (patch.kind !== undefined && patch.kind !== status.kind) {
          // What a status means is stamped on the Opportunities in it
          // (`closedAt`, `closedKind`), so it changes only while none is.
          const inUse = await this.#inUseCount(em, code);
          if (inUse > 0) {
            throw new HttpError(
              409,
              ERROR_CODES.CRM_STATUS_IN_USE,
              `The status "${code}" is used by ${inUse} opportunities, so what it means cannot change.`,
              { statusCode: code, count: inUse },
            );
          }
          status.kind = patch.kind;
        }
        applyStallSettings(status, patch, new Date());

        let previousInitial: string | null = null;
        if (patch.isInitial === false && status.isInitial) {
          throw new HttpError(
            409,
            ERROR_CODES.CRM_STATUS_INITIAL_REQUIRED,
            'The workflow needs an initial status. Make another status the initial one instead.',
          );
        }
        if (patch.isInitial === true && !status.isInitial) {
          if (status.kind !== 'open') {
            throw workflowInvalid(
              'initial_must_be_open',
              `The initial status "${code}" must be an open status.`,
            );
          }
          await em.flush();
          previousInitial = await this.#moveInitialFlag(em, status);
        }
        return {
          before: previousInitial ? { ...before, initialStatusCode: previousInitial } : before,
          after: snapshot(status),
        };
      },
    );
  }

  async deleteStatus(code: string): Promise<void> {
    await this.#configure(
      { action: 'crm.status.delete', objectType: 'crm_opportunity_status', objectId: code },
      async (em) => {
        // Locked before the count below: a transition (or a creation) into this
        // status holds the row shared until it commits, so this waits for it
        // and then counts what it wrote (research N-R12).
        const status = await em.findOne(CrmOpportunityStatus, { code }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!status) throw statusNotFound(code);
        if (status.isInitial) {
          throw new HttpError(
            409,
            ERROR_CODES.CRM_STATUS_INITIAL_REQUIRED,
            'The initial status cannot be deleted. Make another status the initial one first.',
          );
        }
        const inUse = await this.#inUseCount(em, code);
        if (inUse > 0) {
          throw new HttpError(
            409,
            ERROR_CODES.CRM_STATUS_IN_USE,
            `The status "${code}" is used by ${inUse} opportunities and cannot be deleted.`,
            { statusCode: code, count: inUse },
          );
        }
        // `specs/209-quote-led-crm/` A-2, hole H-3 — a stage a quote trigger moves to is
        // refused before anything cascades, mode on or off; the foreign key's `restrict` is the
        // backstop. The order-status mappings still go with the stage (FR-003).
        const triggerMappings = await em.find(CrmQuoteTriggerMapping, { opportunityStatusCode: code });
        if (triggerMappings.length > 0) {
          const triggerCodes = triggerMappings.map((mapping) => mapping.triggerCode).sort();
          throw new HttpError(
            409,
            ERROR_CODES.CRM_STATUS_IN_TRIGGER_MAPPING,
            `The status "${code}" is the target of the quote triggers ${triggerCodes.join(', ')} and cannot be deleted.`,
            { statusCode: code, triggerCodes },
          );
        }
        // A status takes its transitions and its mappings with it, and nothing else.
        const [transitions, mappings] = await Promise.all([
          em.find(CrmOpportunityStatusTransition, {
            $or: [{ fromStatusCode: code }, { toStatusCode: code }],
          }),
          em.find(CrmOrderStatusMapping, { opportunityStatusCode: code }),
        ]);
        const before = {
          ...snapshot(status),
          transitions: transitions.map((edge) => `${edge.fromStatusCode}>${edge.toStatusCode}`).sort(),
          mappings: mappings.map((mapping) => `${mapping.direction}:${mapping.orderStatusCode}`).sort(),
        };
        em.remove(transitions);
        em.remove(mappings);
        em.remove(status);
        return { before, after: null };
      },
    );
  }

  /**
   * `PUT /crm/statuses/order` (issue #1560): the whole list in its new order,
   * one Command, so one audit entry and no half-moved list. Every status row
   * is locked first, so a concurrent create, delete or reorder waits for this
   * one and then sees the list it left. The weights are rewritten as
   * {@link REORDER_WEIGHT_STEP} apart, leaving room for a status added later.
   */
  async reorderStatuses(input: ReorderOpportunityStatusesRequest): Promise<void> {
    await this.#configure(
      { action: 'crm.status.reorder', objectType: 'crm_opportunity_status', objectId: 'order' },
      async (em) => {
        const statuses = await em.find(
          CrmOpportunityStatus,
          {},
          { orderBy: { weight: 'asc', code: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE },
        );
        const before = statuses.map((status) => status.code);
        assertCompleteOrder(before, input.orderedCodes);
        const byCode = new Map(statuses.map((status) => [status.code, status]));
        input.orderedCodes.forEach((code, index) => {
          const status = byCode.get(code);
          if (status) status.weight = (index + 1) * REORDER_WEIGHT_STEP;
        });
        return { before: { order: before }, after: { order: [...input.orderedCodes] } };
      },
    );
  }

  async setTransitions(input: SetOpportunityTransitionsRequest): Promise<void> {
    await this.#configure(
      { action: 'crm.status.set_transitions', objectType: 'crm_opportunity_status', objectId: 'graph' },
      async (em) => {
        const codes = new Set((await em.find(CrmOpportunityStatus, {})).map((status) => status.code));
        const existing = await em.find(CrmOpportunityStatusTransition, {});
        const byKey = new Map(existing.map((edge) => [`${edge.fromStatusCode}>${edge.toStatusCode}`, edge]));
        const added: string[] = [];
        const removed: string[] = [];

        for (const edge of input.add ?? []) {
          if (!codes.has(edge.fromStatusCode) || !codes.has(edge.toStatusCode)) {
            throw workflowInvalid(
              'transition_unknown_status',
              `A transition names a status that is not configured: ${edge.fromStatusCode} → ${edge.toStatusCode}.`,
            );
          }
          const key = `${edge.fromStatusCode}>${edge.toStatusCode}`;
          if (byKey.has(key)) continue;
          byKey.set(
            key,
            em.create(CrmOpportunityStatusTransition, {
              fromStatusCode: edge.fromStatusCode,
              toStatusCode: edge.toStatusCode,
            }),
          );
          added.push(key);
        }
        for (const edge of input.remove ?? []) {
          const key = `${edge.fromStatusCode}>${edge.toStatusCode}`;
          const row = byKey.get(key);
          if (!row) continue;
          em.remove(row);
          byKey.delete(key);
          removed.push(key);
        }
        return { before: { removed }, after: { added } };
      },
    );
  }

  /**
   * Replace the whole set of Order-status mappings.
   *
   * The Order status a mapping names is held by value and not checked here: the
   * Order workflow is the operator's and is validated where it is used, by the
   * Orders transition port, which answers `unknown_status` for one that is
   * gone. The admin screen offers only statuses the Orders API lists.
   */
  async setOrderStatusMappings(input: SetOrderStatusMappingsRequest): Promise<void> {
    await this.#configure(
      { action: 'crm.mapping.set', objectType: 'crm_status_mapping', objectId: 'mappings' },
      async (em) => {
        const codes = new Set((await em.find(CrmOpportunityStatus, {})).map((status) => status.code));
        const seen = new Set<string>();
        for (const mapping of input.mappings) {
          if (!codes.has(mapping.opportunityStatusCode)) {
            throw workflowInvalid(
              'mapping_unknown_status',
              `A mapping names an opportunity status that is not configured: ${mapping.opportunityStatusCode}.`,
            );
          }
          // Uniqueness is per direction, on the side the mapping is read from:
          // one Order status per Opportunity status going forward, one
          // Opportunity status per Order status coming back. Several Order
          // statuses may lead to one Opportunity status.
          const forward = mapping.direction === 'opportunity_to_order';
          const key = `${mapping.direction}:${forward ? mapping.opportunityStatusCode : mapping.orderStatusCode}`;
          if (seen.has(key)) {
            throw forward
              ? workflowInvalid(
                  'mapping_duplicate',
                  `The opportunity status "${mapping.opportunityStatusCode}" is mapped more than once.`,
                )
              : workflowInvalid(
                  'mapping_duplicate_order_status',
                  `The order status "${mapping.orderStatusCode}" is mapped more than once.`,
                );
          }
          seen.add(key);
        }

        const existing = await em.find(CrmOrderStatusMapping, {});
        const describe = (rows: Array<{ direction: string; opportunityStatusCode: string; orderStatusCode: string }>) =>
          rows
            .map((row) => `${row.direction}:${row.opportunityStatusCode}>${row.orderStatusCode}`)
            .sort();
        const before = { mappings: describe(existing) };
        em.remove(existing);
        // Flushed before the inserts: the partial unique indexes would see the
        // old and the new row for one status side by side otherwise.
        await em.flush();
        for (const mapping of input.mappings) {
          em.create(CrmOrderStatusMapping, {
            direction: mapping.direction,
            opportunityStatusCode: mapping.opportunityStatusCode,
            orderStatusCode: mapping.orderStatusCode,
            // The "every Order" rule is a property of the reverse direction only.
            requireAllOrders: mapping.direction === 'order_to_opportunity' && (mapping.requireAllOrders ?? false),
          });
        }
        return { before, after: { mappings: describe(input.mappings) } };
      },
    );
  }

  /**
   * `PUT /crm/quote-trigger-mappings` (`specs/209-quote-led-crm/` FR-040): replaces the whole
   * set, one Command `crm.quote_trigger_mapping.set`. A trigger maps to one stage at most; a
   * trigger mapped to nothing has no row. `isOffered` is the trigger registry's `has`: a code no
   * present module offers is refused. Whether the mode is on is the route's to ask.
   */
  async setQuoteTriggerMappings(
    input: SetQuoteTriggerMappingsRequest,
    isOffered: (triggerCode: string) => boolean,
  ): Promise<void> {
    await this.#configure(
      { action: 'crm.quote_trigger_mapping.set', objectType: 'crm_quote_trigger_mapping', objectId: 'mappings' },
      async (em) => {
        const codes = new Set((await em.find(CrmOpportunityStatus, {})).map((status) => status.code));
        const seen = new Set<string>();
        for (const mapping of input.mappings) {
          if (!isOffered(mapping.triggerCode)) {
            throw workflowInvalid(
              'trigger_mapping_unknown_trigger',
              `A mapping names a quote trigger that is not offered: ${mapping.triggerCode}.`,
            );
          }
          if (!codes.has(mapping.opportunityStatusCode)) {
            throw workflowInvalid(
              'trigger_mapping_unknown_status',
              `A quote trigger is mapped to an opportunity status that is not configured: ${mapping.opportunityStatusCode}.`,
            );
          }
          if (seen.has(mapping.triggerCode)) {
            throw workflowInvalid(
              'trigger_mapping_duplicate',
              `The quote trigger "${mapping.triggerCode}" is mapped more than once.`,
            );
          }
          seen.add(mapping.triggerCode);
        }
        const existing = await em.find(CrmQuoteTriggerMapping, {});
        const describe = (rows: ReadonlyArray<{ triggerCode: string; opportunityStatusCode: string }>) =>
          rows.map((row) => `${row.triggerCode}>${row.opportunityStatusCode}`).sort();
        const before = { mappings: describe(existing) };
        em.remove(existing);
        // Flushed before the inserts: the unique trigger key would see the old and the new row.
        await em.flush();
        for (const mapping of input.mappings) {
          em.create(CrmQuoteTriggerMapping, {
            triggerCode: mapping.triggerCode,
            opportunityStatusCode: mapping.opportunityStatusCode,
          });
        }
        try {
          await em.flush();
        } catch (error) {
          // A stage deleted between the read above and this insert: the delete holds the stage
          // `for update`, so the insert waited for it and its foreign key found the stage gone —
          // answered as a request sent after the delete is. (The other way round, the delete
          // waits for this commit, then sees the mapping and refuses `CRM_STATUS_IN_TRIGGER_MAPPING`.)
          if (isTriggerMappingStageGone(error)) {
            throw Object.assign(
              workflowInvalid(
                'trigger_mapping_unknown_status',
                'A quote trigger is mapped to an opportunity status that was deleted meanwhile.',
              ),
              { cause: error },
            );
          }
          throw error;
        }
        return { before, after: { mappings: describe(input.mappings) } };
      },
    );
  }

  /**
   * Replace the set of statuses from which a linked document's value counts
   * (FR-031), and ask for every computed Opportunity to be recalculated.
   *
   * An Order status is held by value and not checked, for the reason a mapping
   * is not: the Order workflow is the operator's, and a code no Order is in
   * simply never counts. The Quote Request statuses are a fixed set and the
   * request schema holds them to it.
   *
   * The recalculation is **enqueued after the commit** and not awaited as
   * work: until the job has run, the stored figures are the old ones.
   */
  async setValueCountingStatuses(input: SetValueCountingStatusesRequest): Promise<void> {
    await this.commandBus.run({
      action: 'crm.value_counting.set',
      objectType: 'crm_value_counting',
      objectId: 'counting',
      run: async ({ em }) => {
        const existing = await em.find(CrmValueCountingStatus, {});
        const describe = (kind: 'order' | 'quote_request') =>
          existing
            .filter((row) => row.documentKind === kind)
            .map((row) => row.statusCode)
            .sort();
        const before = { order: describe('order'), quoteRequest: describe('quote_request') };
        const order = [...new Set(input.order)].sort();
        const quoteRequest = [...new Set(input.quoteRequest)].sort();
        em.remove(existing);
        // Flushed before the inserts: the unique index would see the old and
        // the new row for one status side by side otherwise.
        await em.flush();
        for (const statusCode of order) em.create(CrmValueCountingStatus, { documentKind: 'order', statusCode });
        for (const statusCode of quoteRequest) {
          em.create(CrmValueCountingStatus, { documentKind: 'quote_request', statusCode });
        }
        return { result: undefined, before, after: { order, quoteRequest } };
      },
    });
    await this.requestValueRecalculation();
  }
}
