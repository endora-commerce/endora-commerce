/**
 * `opportunityCommandPort.setCustomFieldValues` against its siblings
 * (issue #1990, follow-up to #1976 / `specs/186-aggregate-ports/` US9):
 *
 * - `expectedVersion` is honoured as `update` honours it — the route's
 *   `If-Match` — checked under the Opportunity's row lock and refused
 *   `409 VERSION_CONFLICT` before the caller's `merge` runs (research R-16.6).
 * - A merge that changes nothing writes nothing: no audit entry, no version
 *   bump, no value-change row — as `projectCommandPort` and the catalog ports
 *   answer `skipAudit`.
 *
 * The admin `PATCH` is not this method: what it records for a body that changes
 * nothing is pinned last, unchanged by this follow-up.
 *
 * Driven through the module's own code on a real `CommandBus` over the
 * in-memory EntityManager (`opportunity-service.testing.ts`).
 */
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';
import { SENTINEL, asAdmin, harness as harnessOver, seed } from './opportunity-service.testing.js';

function harness() {
  return harnessOver(
    sealedCommandHookRegistry({
      hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'crm', ...declaration })),
      moduleDependencies: {},
      hooks: [],
    }),
  );
}

const valueChanges = (h: ReturnType<typeof harness>) => h.em.table('CrmOpportunityValueChange');

describe('opportunityCommandPort.setCustomFieldValues — expectedVersion (#1990)', () => {
  it('refuses a stale version with update’s 409, before the merge runs, writing nothing', async () => {
    const h = harness();
    const opportunity = seed(h.em);
    const merge = vi.fn(async (bag: Record<string, unknown>) => ({ ...bag, tier: 'gold' }));

    await expect(
      asAdmin(() => h.port.setCustomFieldValues(opportunity.id, merge, { expectedVersion: opportunity.version + 1 })),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT });

    expect(merge).not.toHaveBeenCalled();
    expect(h.audits).toEqual([]);
    expect(opportunity.version).toBe(2);
    expect(opportunity.customFieldValues).toEqual({ risk: `${SENTINEL}CF` });
  });

  it('writes when the version is current', async () => {
    const h = harness();
    const opportunity = seed(h.em);

    await asAdmin(() =>
      h.port.setCustomFieldValues(opportunity.id, async (bag) => ({ ...bag, tier: 'gold' }), {
        expectedVersion: opportunity.version,
      }),
    );

    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);
    expect(opportunity.version).toBe(3);
    expect(opportunity.customFieldValues).toEqual({ risk: `${SENTINEL}CF`, tier: 'gold' });
  });

  it('refuses a malformed version with 422 before anything is read', async () => {
    const h = harness();
    const opportunity = seed(h.em);
    const merge = vi.fn(async (bag: Record<string, unknown>) => bag);

    await expect(
      asAdmin(() => h.port.setCustomFieldValues(opportunity.id, merge, { expectedVersion: -1 })),
    ).rejects.toMatchObject({ statusCode: 422, code: ERROR_CODES.VALIDATION_FAILED });
    expect(merge).not.toHaveBeenCalled();
    expect(h.audits).toEqual([]);
  });
});

describe('opportunityCommandPort.setCustomFieldValues — a merge that changes nothing (#1990)', () => {
  it('records nothing, leaves the version alone and stores no value change', async () => {
    const h = harness();
    const opportunity = seed(h.em);

    await asAdmin(() => h.port.setCustomFieldValues(opportunity.id, async (bag) => ({ ...bag }), { source: 'erp.sync' }));

    expect(h.audits).toEqual([]);
    expect(opportunity.version).toBe(2);
    expect(opportunity.customFieldValues).toEqual({ risk: `${SENTINEL}CF` });
    expect(valueChanges(h)).toEqual([]);
  });

  it('treats an absent bag and an empty answer as the same bag', async () => {
    const h = harness();
    const opportunity = seed(h.em);
    opportunity.customFieldValues = null as never;

    await asAdmin(() => h.port.setCustomFieldValues(opportunity.id, async () => ({})));

    expect(h.audits).toEqual([]);
    expect(opportunity.version).toBe(2);
  });

  it('still writes a merge that changes one value', async () => {
    const h = harness();
    const opportunity = seed(h.em);

    await asAdmin(() => h.port.setCustomFieldValues(opportunity.id, async (bag) => ({ ...bag, risk: 'low' })));

    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);
    expect(opportunity.version).toBe(3);
    expect(valueChanges(h)).toHaveLength(1);
  });
});

describe('the admin PATCH is unchanged by #1990', () => {
  it('still records an edit whose values equal the stored ones', async () => {
    const h = harness();
    const opportunity = seed(h.em);

    await asAdmin(() =>
      h.service.update(opportunity.id, { customFieldValues: { risk: `${SENTINEL}CF` } } as never, null),
    );

    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);
    expect(opportunity.version).toBe(3);
  });
});
