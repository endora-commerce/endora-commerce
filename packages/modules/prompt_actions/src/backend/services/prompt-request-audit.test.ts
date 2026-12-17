/**
 * The audit-log entries of the prompt assistant (issue #2474).
 *
 * Every entry `prompt_actions` writes is a Command's own entry, recorded by the
 * Command Bus on the write's transaction:
 *
 *   - `prompt_action.execute` — a confirmed plan ran (or was handed to a bulk run);
 *   - `prompt_action.complete` — a delegated bulk run finished, recorded once, by
 *     the poll that wins the completion claim;
 *   - `prompt_action.refused` — the request was refused, at interpretation or at
 *     execution.
 *
 * The state is names only (`specs/conventions/audit-state.md` §1/§2): status and
 * phase codes, ids, counts, tool ids, the provider code and the model id, and the
 * names of the fields the write changed. Never the prompt, an operation's
 * params or headline, or the refusal detail. §6: every value-bearing field is
 * seeded with a sentinel, and `expectNoAuditValues` reads what was recorded.
 *
 * The bus is the real `CommandBus` over an in-memory entity manager whose
 * conditional `nativeUpdate` honours the `status` it is given, so the claim on
 * completion behaves as the database's does for two polls in a row.
 */
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type { BulkProgressSnapshot, PromptActionPlan } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { PROMPT_ACTIONS_AUDIT_KEYS } from '../commands/prompt-action-audit-state.js';
import type { PromptActionRequest } from '../entities/prompt-action-request.entity.js';
import type { InterpretOutcome, InterpreterService } from './interpreter.service.js';
import { PermissionRevoked, type PlanExecutorService } from './plan-executor.service.js';
import { PromptRequestService, type OperatorContext } from './prompt-request.service.js';

const ADMIN = randomUUID();
const BULK_ID = randomUUID();
const PROMPT = 'S2474-PROMPT set the stock of S2474-SKU to 470';
const PARAM = 'S2474-PARAM';
const HEADLINE = 'S2474-HEADLINE';
const SUMMARY = 'S2474-SUMMARY';
const DETAIL = 'S2474-DETAIL';
const FAILURE = 'S2474-FAILURE';
const SENTINELS = [PROMPT, 'S2474-SKU', PARAM, HEADLINE, SUMMARY, DETAIL, FAILURE, 470470];

const PLAN: PromptActionPlan = {
  summary: SUMMARY,
  bulkLimit: 500,
  operations: [
    {
      toolId: 'inventory.set_stock_level',
      moduleId: 'inventory',
      params: { sku: PARAM, onHand: 470470 },
      requiredPermission: 'inventory:write',
      preview: { headline: HEADLINE, affectedCount: 1 },
    },
  ],
};

const OP: OperatorContext = {
  adminUserId: ADMIN,
  language: 'en',
  auditCtx: { ipAddress: '203.0.113.7', userAgent: 'S2474-AGENT', requestId: 'req-2474' },
};

/**
 * An in-memory `prompt_action_requests` table behind a unit of work, in the
 * shape MikroORM gives the service: a loaded entity is the EntityManager's own
 * copy, `flush` writes the copies back, `nativeUpdate` writes the table alone,
 * and `refresh` re-reads the table into the copy.
 */
function memoryEm() {
  const rows = new Map<string, Record<string, unknown>>();
  const managed = new Map<string, Record<string, unknown>>();
  const copy = (row: Record<string, unknown>) => structuredClone(row);
  const em = {
    count: async () => 0,
    create: (_entity: unknown, data: Record<string, unknown>) => {
      const now = new Date();
      const entity: Record<string, unknown> = {
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
        language: null,
        provider: null,
        model: null,
        plan: null,
        clarification: null,
        conversation: null,
        result: null,
        error: null,
        bulkOperationId: null,
        seenAt: null,
        confirmedAt: null,
        finishedAt: null,
        ...data,
      };
      managed.set(entity['id'] as string, entity);
      return entity;
    },
    flush: async () => {
      for (const [id, entity] of managed) rows.set(id, copy(entity));
    },
    clear: () => managed.clear(),
    refresh: async (entity: Record<string, unknown>) => {
      Object.assign(entity, copy(rows.get(entity['id'] as string)!));
      return entity;
    },
    findOne: async (_entity: unknown, where: Record<string, unknown>) => {
      const id = where['id'] as string;
      if (managed.has(id)) return managed.get(id);
      const row = rows.get(id);
      if (!row) return null;
      const entity = copy(row);
      managed.set(id, entity);
      return entity;
    },
    nativeUpdate: async (
      _entity: unknown,
      where: Record<string, unknown>,
      data: Record<string, unknown>,
    ) => {
      const row = rows.get(where['id'] as string);
      if (!row) return 0;
      for (const [key, value] of Object.entries(where)) {
        if (row[key] !== value) return 0;
      }
      Object.assign(row, copy(data));
      return 1;
    },
    transactional: async <T>(cb: (tx: unknown) => Promise<T>): Promise<T> => cb(em),
    fork: () => em,
  };
  return { em: em as unknown as EntityManager, rows };
}

function harness(opts: {
  outcome: InterpretOutcome;
  execute?: () => Promise<{ result: unknown; bulkOperationId?: string }>;
  progress?: BulkProgressSnapshot;
}) {
  const { em, rows } = memoryEm();
  const entries: RecordAuditInput[] = [];
  const commandBus = new CommandBus(
    { em: { fork: () => em } } as never,
    {
      recordWithin: (_em: unknown, input: RecordAuditInput) => {
        entries.push(structuredClone(input));
        return input as never;
      },
    } as never,
    new EventBus(),
  );
  const service = new PromptRequestService({
    emFactory: () => em,
    interpreter: { interpret: async () => opts.outcome } as unknown as InterpreterService,
    executor: {
      execute:
        opts.execute ??
        (async () => ({
          result: {
            outcome: 'completed',
            operations: [{ toolId: 'inventory.set_stock_level', status: 'succeeded' }],
          },
        })),
    } as unknown as PlanExecutorService,
    visibilityFor: () => ({
      hasPermission: async () => true,
      isModuleInstalled: async () => true,
    }),
    ...(opts.progress ? { bulkProgressReader: async () => opts.progress! } : {}),
    commandBus,
  });
  return { service, entries, rows };
}

const planned: InterpretOutcome = {
  kind: 'plan',
  plan: PLAN,
  conversation: { turns: [PROMPT] },
  provider: 'anthropic',
  model: 'claude-test-1',
} as unknown as InterpretOutcome;

const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
  withSystemScopeActingFor(ADMIN, 'prompt_actions audit-state test', fn);

describe('prompt_actions audit-log entries are the Command Bus entries (#2474)', () => {
  it('confirm records exactly one prompt_action.execute entry, names only, for the operator', async () => {
    const h = harness({ outcome: planned });
    const row = await asAdmin(async () => {
      const submitted = await h.service.submit(OP, PROMPT);
      return h.service.confirm(OP, submitted.id);
    });

    expect(row.status).toBe('completed');
    expect(h.entries.map((e) => e.action)).toEqual(['prompt_action.execute']);
    const [entry] = h.entries;
    expect(entry!.objectType).toBe('prompt_action_request');
    expect(entry!.objectId).toBe(row.id);
    expect(entry!.actorAdminUserId ?? null).toBe(ADMIN);
    expect(entry!.stateAfter).toEqual({
      status: 'completed',
      changedFields: ['finishedAt', 'result', 'status'],
      operationCount: 1,
      toolIds: ['inventory.set_stock_level'],
      provider: 'anthropic',
      model: 'claude-test-1',
    });
    expectNoAuditValues(h.entries, SENTINELS);
  });

  it('a refusal at interpretation is one prompt_action.refused entry without the detail', async () => {
    const h = harness({ outcome: { kind: 'refused', detail: DETAIL } });
    const row = await asAdmin(() => h.service.submit(OP, PROMPT));

    expect(row.status).toBe('refused');
    expect(row.error).toBe(DETAIL);
    expect(h.entries.map((e) => e.action)).toEqual(['prompt_action.refused']);
    expect(h.entries[0]!.objectId).toBe(row.id);
    expect(h.entries[0]!.actorAdminUserId ?? null).toBe(ADMIN);
    expect(h.entries[0]!.stateAfter).toEqual({
      status: 'refused',
      phase: 'interpretation',
      changedFields: ['error', 'finishedAt', 'status'],
    });
    expectNoAuditValues(h.entries, SENTINELS);
  });

  it('a permission revoked at execution is one prompt_action.refused entry, phase execution', async () => {
    const h = harness({
      outcome: planned,
      execute: async () => {
        throw new PermissionRevoked('inventory.set_stock_level', 'inventory:write');
      },
    });
    const id = await asAdmin(async () => (await h.service.submit(OP, PROMPT)).id);
    await expect(asAdmin(() => h.service.confirm(OP, id))).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(h.rows.get(id)!['status']).toBe('refused');
    expect(h.entries.map((e) => e.action)).toEqual(['prompt_action.refused']);
    expect(h.entries[0]!.stateAfter).toEqual({
      status: 'refused',
      phase: 'execution',
      changedFields: ['error', 'finishedAt', 'status'],
    });
    expectNoAuditValues(h.entries, SENTINELS);
  });

  it('a delegated bulk run records execute on confirm and complete once, on the poll that finishes it', async () => {
    const h = harness({
      outcome: planned,
      execute: async () => ({
        result: {
          outcome: 'completed',
          operations: [
            { toolId: 'inventory.set_stock_level', status: 'delegated', bulkOperationId: BULK_ID },
          ],
        },
        bulkOperationId: BULK_ID,
      }),
      progress: {
        total: 3,
        succeeded: 2,
        failed: 1,
        failures: [{ id: 'p-1', reason: FAILURE }],
        terminal: 'completed',
        error: null,
      },
    });

    const id = await asAdmin(async () => {
      const submitted = await h.service.submit(OP, PROMPT);
      const confirmed = await h.service.confirm(OP, submitted.id);
      expect(confirmed.status).toBe('executing');
      return submitted.id;
    });
    const first = await asAdmin(() => h.service.get(OP, id));
    const second = await asAdmin(() => h.service.get(OP, id));

    expect(first.status).toBe('completed_with_errors');
    expect(second.status).toBe('completed_with_errors');
    expect(h.entries.map((e) => e.action)).toEqual([
      'prompt_action.execute',
      'prompt_action.complete',
    ]);
    expect(h.entries[0]!.stateAfter).toEqual({
      status: 'executing',
      changedFields: ['bulkOperationId', 'result'],
      bulkOperationId: BULK_ID,
      operationCount: 1,
      toolIds: ['inventory.set_stock_level'],
      provider: 'anthropic',
      model: 'claude-test-1',
    });
    expect(h.entries[1]!.objectId).toBe(id);
    expect(h.entries[1]!.actorAdminUserId ?? null).toBe(ADMIN);
    expect(h.entries[1]!.stateAfter).toEqual({
      status: 'completed_with_errors',
      changedFields: ['finishedAt', 'result', 'status'],
      bulkOperationId: BULK_ID,
      operationCount: 1,
    });
    expectNoAuditValues(h.entries, SENTINELS);
  });

  it('a generic execution failure stays queue state, with no entry', async () => {
    const failing = harness({
      outcome: planned,
      execute: async () => {
        throw new Error(FAILURE);
      },
    });
    const id = await asAdmin(async () => (await failing.service.submit(OP, PROMPT)).id);
    await expect(asAdmin(() => failing.service.confirm(OP, id))).rejects.toThrow(FAILURE);
    expect(failing.rows.get(id)!['status']).toBe('failed');
    expect(failing.entries).toEqual([]);
  });

  it('every recorded state key is in PROMPT_ACTIONS_AUDIT_KEYS', async () => {
    const keys: string[] = [];
    for (const outcome of [planned, { kind: 'refused', detail: DETAIL } as InterpretOutcome]) {
      const h = harness({ outcome });
      await asAdmin(async () => {
        const row: PromptActionRequest = await h.service.submit(OP, PROMPT);
        if (row.status === 'awaiting_confirmation') await h.service.confirm(OP, row.id);
      });
      for (const entry of h.entries) {
        for (const state of [entry.stateBefore, entry.stateAfter]) {
          keys.push(...Object.keys((state as Record<string, unknown> | null) ?? {}));
        }
      }
    }
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(PROMPT_ACTIONS_AUDIT_KEYS.has(key), key).toBe(true);
  });
});
