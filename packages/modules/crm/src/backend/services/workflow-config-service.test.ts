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
