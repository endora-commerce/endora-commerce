import { ForeignKeyConstraintViolationException } from '@mikro-orm/core';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { CrmOpportunityStatus } from '../entities/crm-opportunity-status.entity.js';
import { WorkflowConfigService } from './workflow-config-service.js';

/**
 * `specs/209-quote-led-crm/` FR-040 — a quote trigger mapping inserted while its stage is deleted.
 * The delete holds the stage `for update`, so the insert waits for it and the foreign key finds
 * the stage gone: the answer is the one a request sent after the delete gets, not a bare 500.
 */
function service(flushError: unknown) {
  let flushes = 0;
  const em = {
    find: vi.fn(async (entity: unknown) => (entity === CrmOpportunityStatus ? [{ code: 'quoted' }] : [])),
    remove: vi.fn(),
    create: vi.fn(),
    execute: vi.fn(async () => []),
    flush: vi.fn(async () => {
      flushes += 1;
      // The first flush removes the old set; the second inserts the new one.
      if (flushes === 2) throw flushError;
    }),
  };
  const commandBus = { run: vi.fn(async (command: { run(ctx: unknown): Promise<unknown> }) => command.run({ em })) };
  return new WorkflowConfigService(commandBus as never, {} as never);
}

function foreignKey(constraint: string): ForeignKeyConstraintViolationException {
  return new ForeignKeyConstraintViolationException(
    Object.assign(new Error(`insert violates foreign key constraint "${constraint}"`), { code: '23503', constraint }),
  );
}

const MAPPINGS = { mappings: [{ triggerCode: 'sent', opportunityStatusCode: 'quoted' }] };

describe('WorkflowConfigService.setQuoteTriggerMappings — the stage deleted meanwhile', () => {
  it('answers 422 trigger_mapping_unknown_status, carrying the database error', async () => {
    const error = foreignKey('crm_quote_trigger_mappings_status_fk');
    const refused = await service(error)
      .setQuoteTriggerMappings(MAPPINGS as never, () => true)
      .catch((thrown: unknown) => thrown);
    expect(refused).toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.CRM_WORKFLOW_INVALID,
      details: { rule: 'trigger_mapping_unknown_status' },
      cause: error,
    });
  });

  it('lets any other database error through as it is', async () => {
    const error = foreignKey('some_other_fk');
    await expect(service(error).setQuoteTriggerMappings(MAPPINGS as never, () => true)).rejects.toBe(error);
  });
});

/**
 * `specs/224-crm-stalled-opportunities/` FR-010 – FR-014 — the idle threshold and the win
 * probability of a status, written by the status Commands.
 */
describe('WorkflowConfigService — idle threshold and win probability (feature 224)', () => {
  type Row = Record<string, unknown> & { code: string; kind: string };

  function harness(row: Row | null, inUse = 0) {
    const created: Row[] = [];
    const em = {
      findOne: vi.fn(async (_entity: unknown, where: { code?: string; isInitial?: boolean }) =>
        where.code !== undefined ? (where.code === row?.code ? row : null) : null,
      ),
      create: vi.fn((_entity: unknown, data: Row) => {
        const status = { isInitial: false, weight: 100, color: '#64748b', name: {}, ...data };
        created.push(status);
        return status;
      }),
      execute: vi.fn(async () => [{ n: inUse }]),
      flush: vi.fn(async () => undefined),
    };
    const runs: Array<{ action: string; before: unknown; after: unknown }> = [];
    const commandBus = {
      run: vi.fn(async (command: { action: string; run(ctx: unknown): Promise<{ before: unknown; after: unknown }> }) => {
        const result = await command.run({ em });
        runs.push({ action: command.action, before: result.before, after: result.after });
        return result;
      }),
    };
    const workflowRead = { loadGraph: vi.fn(async () => ({ assertValid: () => undefined })) };
    const service = new WorkflowConfigService(commandBus as never, workflowRead as never);
    return { service, runs, created };
  }

  const openStatus = (): Row => ({
    code: 'offer_sent',
    name: {},
    defaultName: 'Offer sent',
    kind: 'open',
    isInitial: false,
    weight: 30,
    color: '#64748b',
    stallThresholdDays: null,
    stallThresholdSetAt: null,
    winProbability: null,
  });

  it('a patch of the threshold alone is its own action, and the audit state carries the old and new value', async () => {
    const row = openStatus();
    const { service, runs } = harness(row);
    await service.updateStatus('offer_sent', { stallThresholdDays: 7 });
    expect(runs).toHaveLength(1);
    expect(runs[0]!.action).toBe('crm.status.set_stall_threshold');
    expect(runs[0]!.before).toMatchObject({ stallThresholdDays: null });
    expect(runs[0]!.after).toMatchObject({ stallThresholdDays: 7 });
    // Derived bookkeeping, not configuration: kept out of the audit state (audit-state.md §7).
    expect(runs[0]!.after).not.toHaveProperty('stallThresholdSetAt');
    expect(row.stallThresholdSetAt).toBeInstanceOf(Date);
  });

  it('a new value moves the moment it took effect; the same value leaves it; null clears both', async () => {
    const earlier = new Date('2026-01-01T00:00:00.000Z');
    const row = { ...openStatus(), stallThresholdDays: 7, stallThresholdSetAt: earlier };
    const { service } = harness(row);
    await service.updateStatus('offer_sent', { stallThresholdDays: 7 });
    expect(row.stallThresholdSetAt).toBe(earlier);
    await service.updateStatus('offer_sent', { stallThresholdDays: 10 });
    expect(row.stallThresholdSetAt).not.toBe(earlier);
    expect((row.stallThresholdSetAt as Date).getTime()).toBeGreaterThan(earlier.getTime());
    await service.updateStatus('offer_sent', { stallThresholdDays: null });
    expect(row.stallThresholdDays).toBeNull();
    expect(row.stallThresholdSetAt).toBeNull();
  });

  it('the probability rides on crm.status.update, with the threshold or anything else', async () => {
    const row = openStatus();
    const { service, runs } = harness(row);
    await service.updateStatus('offer_sent', { winProbability: 40, stallThresholdDays: 5 });
    expect(runs[0]!.action).toBe('crm.status.update');
    expect(runs[0]!.after).toMatchObject({ winProbability: 40, stallThresholdDays: 5 });
    expect(row.winProbability).toBe(40);
  });

  it('a kind changed from open to won clears the threshold and the probability in the same Command (FR-013)', async () => {
    const row = { ...openStatus(), stallThresholdDays: 7, stallThresholdSetAt: new Date(), winProbability: 60 };
    const { service, runs } = harness(row, 0);
    await service.updateStatus('offer_sent', { kind: 'won' });
    expect(row).toMatchObject({ kind: 'won', stallThresholdDays: null, stallThresholdSetAt: null, winProbability: null });
    expect(runs[0]!.before).toMatchObject({ stallThresholdDays: 7, winProbability: 60 });
    expect(runs[0]!.after).toMatchObject({ stallThresholdDays: null, winProbability: null });
  });

  it('refuses a threshold or a probability on a status that is not open — 422 stall_threshold_not_open', async () => {
    for (const patch of [{ stallThresholdDays: 3 }, { winProbability: 10 }]) {
      const { service } = harness({ ...openStatus(), kind: 'lost' });
      await expect(service.updateStatus('offer_sent', patch)).rejects.toMatchObject({
        statusCode: 422,
        code: ERROR_CODES.CRM_WORKFLOW_INVALID,
        details: { rule: 'stall_threshold_not_open', code: 'stall_threshold_not_open' },
      });
    }
    // And when the same patch moves the kind away from open.
    const { service } = harness(openStatus(), 0);
    await expect(service.updateStatus('offer_sent', { kind: 'won', stallThresholdDays: 3 })).rejects.toMatchObject({
      details: { rule: 'stall_threshold_not_open' },
    });
  });

  it('creates an open status with a threshold and a probability; refuses them on a won one', async () => {
    const { service, created, runs } = harness(null);
    await service.createStatus({ code: 'demo', defaultName: 'Demo', kind: 'open', stallThresholdDays: 14, winProbability: 20 });
    expect(created[0]).toMatchObject({ stallThresholdDays: 14, winProbability: 20 });
    expect(created[0]!.stallThresholdSetAt).toBeInstanceOf(Date);
    expect(runs[0]!.after).toMatchObject({ stallThresholdDays: 14, winProbability: 20 });
    await expect(
      harness(null).service.createStatus({ code: 'done', defaultName: 'Done', kind: 'won', stallThresholdDays: 14 }),
    ).rejects.toMatchObject({ details: { rule: 'stall_threshold_not_open' } });
  });
});
