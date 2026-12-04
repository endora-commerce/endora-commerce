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
 * The admin `PATCH` and `opportunityCommandPort.update` share the Command, and
 * skip an edit that changes nothing the same way (issue #2223): pinned last.
 *
 * Driven through the module's own code on a real `CommandBus` over the
 * in-memory EntityManager (`opportunity-service.testing.ts`).
 */
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { OPPORTUNITY_HOOKABLE_ACTIONS } from '@endora-commerce/contracts';
import { recordingCommandHooks, sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../manifest.js';
import type { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { CrmOpportunityReference } from '../entities/crm-opportunity-reference.entity.js';
import { CrmOpportunityTag } from '../entities/crm-opportunity-tag.entity.js';
import { CONTACT, HOOK_MODULE, SENTINEL, asAdmin, harness as harnessOver, seed } from './opportunity-service.testing.js';

const TAG_A = '00000000-0000-4000-8000-000000222301';
const TAG_B = '00000000-0000-4000-8000-000000222302';

function harness() {
  return harnessOver(
    sealedCommandHookRegistry({
      hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'crm', ...declaration })),
      moduleDependencies: {},
      hooks: [],
    }),
  );
}

/** The same, with one slot module's `beforeCommit` hook on `crm.opportunity.update`, writing nothing. */
function harnessWithSlotHook() {
  const recording = recordingCommandHooks();
  const h = harnessOver(
    sealedCommandHookRegistry({
      hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'crm', ...declaration })),
      moduleDependencies: { [HOOK_MODULE]: ['crm'] },
      hooks: [{ moduleId: HOOK_MODULE, entries: [recording.on(OPPORTUNITY_HOOKABLE_ACTIONS.update)] }],
    }),
  );
  return { ...h, recording };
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

describe('the admin PATCH and the port’s update skip an edit that changes nothing (#2223)', () => {
  /** A description reference and two taggings, so a write of either would show. */
  function seeded(h: ReturnType<typeof harness>) {
    const opportunity = seed(h.em);
    opportunity.manualValue = '193.10';
    h.em.create(CrmOpportunityReference, {
      opportunityId: opportunity.id,
      sourceKind: 'description',
      sourceId: null,
    } as never);
    h.em.create(CrmOpportunityTag, { opportunityId: opportunity.id, tagId: TAG_A } as never);
    h.em.create(CrmOpportunityTag, { opportunityId: opportunity.id, tagId: TAG_B } as never);
    return opportunity;
  }

  /** Every field `PATCH` edits, each equal to what is stored — some in another written form. */
  const unchangedBody = {
    title: `${SENTINEL}TITLE`,
    description: `${SENTINEL}DESCRIPTION`,
    customerAccountId: CONTACT,
    salesChannelId: null,
    assignedAdminUserId: null,
    valueMode: 'manual',
    // `numeric(14,2)` reads back as `193.10`.
    manualValue: '193.1',
    expectedCloseDate: null,
    // The same set, in another order.
    tagIds: [TAG_B, TAG_A],
    customFieldValues: { risk: `${SENTINEL}CF` },
  } as const;

  function expectNothingWritten(h: ReturnType<typeof harness>, opportunity: CrmOpportunity) {
    expect(h.audits).toEqual([]);
    expect(opportunity.version).toBe(2);
    expect(valueChanges(h)).toEqual([]);
    expect(h.em.table('CrmOpportunityReference')).toHaveLength(1);
    expect(h.em.table('CrmOpportunityTag').map((row) => row.tagId)).toEqual([TAG_A, TAG_B]);
    expect(opportunity).toMatchObject({
      title: `${SENTINEL}TITLE`,
      manualValue: '193.10',
      customFieldValues: { risk: `${SENTINEL}CF` },
    });
  }

  it('records nothing for a PATCH whose every field equals the stored one, normalised', async () => {
    const h = harness();
    const opportunity = seeded(h);

    await asAdmin(() => h.service.update(opportunity.id, unchangedBody as never, opportunity.version));

    expectNothingWritten(h, opportunity);
  });

  it('records nothing for an empty PATCH', async () => {
    const h = harness();
    const opportunity = seeded(h);

    await asAdmin(() => h.service.update(opportunity.id, {}, null));

    expectNothingWritten(h, opportunity);
  });

  it('records nothing for the port’s update that changes nothing, and answers the record as it is', async () => {
    const h = harness();
    const opportunity = seeded(h);

    const record = await asAdmin(() =>
      h.port.update(opportunity.id, unchangedBody as never, { expectedVersion: opportunity.version, source: 'erp.sync' }),
    );

    expectNothingWritten(h, opportunity);
    expect(record).toMatchObject({ id: opportunity.id });
  });

  it('still writes a PATCH that changes one field', async () => {
    const h = harness();
    const opportunity = seeded(h);

    await asAdmin(() => h.service.update(opportunity.id, { ...unchangedBody, manualValue: '193.11' } as never, null));

    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);
    expect(h.audits[0]?.stateAfter).toMatchObject({ changedFields: ['manualValue'] });
    expect(opportunity.version).toBe(3);
    expect(valueChanges(h)).toHaveLength(1);
  });

  it('still writes a PATCH that changes only the tag set', async () => {
    const h = harness();
    const opportunity = seeded(h);

    await asAdmin(() => h.service.update(opportunity.id, { tagIds: [TAG_A] }, null));

    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);
    expect(opportunity.version).toBe(3);
    expect(h.em.table('CrmOpportunityTag').map((row) => row.tagId)).toEqual([TAG_A]);
  });

  it('still writes a PATCH that changes only a custom-field value', async () => {
    const h = harness();
    const opportunity = seeded(h);

    await asAdmin(() => h.service.update(opportunity.id, { customFieldValues: { risk: 'low' } }, null));

    expect(h.audits[0]?.stateAfter).toMatchObject({ changedCustomFields: ['risk'] });
    expect(opportunity.version).toBe(3);
  });

  /**
   * `specs/193-admin-form-extensions/contracts/field-slots.md` §4 (D-300.59):
   * a slot write advances the version even when the owner's fields are equal,
   * because the owner cannot tell whether a hook wrote. An envelope with no
   * key hands no hook a slice, so it is no slot write (ruling on #2247, Q1).
   */
  it('still writes a PATCH whose fields are all equal when it carries slot values', async () => {
    const h = harnessWithSlotHook();
    const opportunity = seeded(h);

    await asAdmin(() =>
      h.service.update(opportunity.id, unchangedBody as never, opportunity.version, {
        extensions: { [HOOK_MODULE]: { externalId: 'E-2223' } },
      }),
    );

    expect(h.recording.calls.map((call) => call.extension)).toEqual([{ externalId: 'E-2223' }]);
    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);
    expect(opportunity.version).toBe(3);
  });

  it('records nothing for a PATCH whose fields are all equal and whose extensions envelope is empty', async () => {
    const h = harnessWithSlotHook();
    const opportunity = seeded(h);

    await asAdmin(() =>
      h.service.update(opportunity.id, unchangedBody as never, opportunity.version, { extensions: {} }),
    );

    expectNothingWritten(h, opportunity);
  });

  it('refuses a PATCH that changes nothing with a stale If-Match — 409, as any edit', async () => {
    const h = harness();
    const opportunity = seeded(h);

    await expect(
      asAdmin(() => h.service.update(opportunity.id, unchangedBody as never, opportunity.version - 1)),
    ).rejects.toMatchObject({ statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT });

    expectNothingWritten(h, opportunity);
  });
});
