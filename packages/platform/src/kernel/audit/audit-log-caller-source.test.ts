import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { AuditLogService } from '../../composition/index.js';
import { HttpError } from '../../http/error-envelope.js';

/**
 * Issue #2672, PR #2717 review — `RecordAuditInput.callerSource` is checked for
 * a writer that records directly through `record` / `recordWithin`, as the
 * Command Bus checks `Command.callerSource`: a code outside
 * `aggregateCommandSourceSchema` is refused with the bus's
 * `422 VALIDATION_FAILED`, and nothing is created or persisted.
 */
function harness() {
  const created: Array<Record<string, unknown>> = [];
  let persisted = 0;
  const em = {
    create: (_entity: unknown, data: Record<string, unknown>) => {
      created.push(data);
      return data;
    },
    persist: () => {
      persisted += 1;
      return { flush: async () => undefined };
    },
  } as unknown as EntityManager;
  return { service: new AuditLogService(() => em), em, created, persisted: () => persisted };
}

const entry = { action: 'thing.update', objectType: 'thing', objectId: 't-1' } as const;

async function refusal(write: () => unknown): Promise<HttpError> {
  try {
    await write();
  } catch (error) {
    return error as HttpError;
  }
  throw new Error('expected the write to be refused');
}

describe('AuditLogService — a direct writer’s callerSource is a caller code (issue #2672)', () => {
  it('records a valid code, and leaves null and an absent one alone', async () => {
    const h = harness();

    await h.service.record({ ...entry, callerSource: 'erp.sync' });
    h.service.recordWithin(h.em, { ...entry, callerSource: 'pim_connector-2' });
    h.service.recordWithin(h.em, { ...entry, callerSource: null });
    h.service.recordWithin(h.em, entry);

    expect(h.created.map((row) => row['callerSource'])).toEqual(['erp.sync', 'pim_connector-2', null, undefined]);
  });

  for (const bad of ['_internal_hooks', 'Erp', 'erp sync', '', 'x'.repeat(65), 'website_rule:r1']) {
    it(`refuses ${JSON.stringify(bad)} on record and recordWithin with 422 VALIDATION_FAILED, writing nothing`, async () => {
      const h = harness();

      for (const write of [
        () => h.service.record({ ...entry, callerSource: bad }),
        () => h.service.recordWithin(h.em, { ...entry, callerSource: bad }),
      ]) {
        const error = await refusal(write);
        expect(error).toBeInstanceOf(HttpError);
        expect(error.statusCode).toBe(422);
        expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      }
      expect(h.created).toEqual([]);
      expect(h.persisted()).toBe(0);
    });
  }
});
