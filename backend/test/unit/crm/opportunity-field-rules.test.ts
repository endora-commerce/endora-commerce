import { describe, expect, it } from 'vitest';
import { OPPORTUNITY_FIELD_SET, OPPORTUNITY_HOOKABLE_ACTIONS, type FieldOverride } from '@endora-commerce/contracts';
import type { CommandHookEntry } from '@endora-commerce/platform/commands';
import { CommandHookRegistry, FormRegistry } from '@endora-commerce/platform/composition';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { manifest } from '../../../../packages/modules/crm/src/manifest.js';
import { opportunityFieldSetRegistration } from '../../../../packages/modules/crm/src/backend/forms/opportunity-field-set.js';
import { ORG, asAdmin, createBody, harness, seed } from '../../../../packages/modules/crm/src/backend/services/opportunity-service.testing.js';

/**
 * `specs/193-admin-form-extensions/` WP-E4, T050 (FR-041, FR-043, D-300.11):
 * a deployment tightens a rule on the opportunity field set, and `crm`'s own
 * Commands — run for real through `OpportunityService` on a real `CommandBus` —
 * are bound by it: the operator's create and edit, and the automatic creation
 * for a placed document, which runs under the system actor.
 *
 * Composed the way `composeModules` composes it: `crm`'s real field set, writer
 * registration and hookable actions, and a deployment override, sealed into a
 * `FormRegistry` that the command-hook registry consults on the bus.
 */

const hookableActions = (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'crm', ...declaration }));

/** The deployment caps a title at its ERP's length. */
const TITLE_OVERRIDE: FieldOverride = {
  target: 'opportunity.title',
  validation: { maxLength: 24 },
  reason: 'The ERP holds 24 characters of a deal name.',
};

/** …and lets only a configurator move a deal to another Sales Channel. */
const CHANNEL_OVERRIDE: FieldOverride = {
  target: 'opportunity.salesChannelId',
  writePermission: 'crm:configure',
  reason: 'Sales Channel attribution is fixed by the sales office.',
};

function ruled(
  granted: readonly string[] = [],
  defaultAssignee: string | null = null,
  overrides: readonly FieldOverride[] = [TITLE_OVERRIDE, CHANNEL_OVERRIDE],
  hooks: readonly CommandHookEntry[] = [],
) {
  const forms = new FormRegistry({
    permissionChecker: () => ({ hasPermission: async (_admin: string, code: string) => granted.includes(code) }) as never,
  });
  forms.registerFieldSets('crm', [opportunityFieldSetRegistration]);
  forms.seal({
    fieldSets: [{ moduleId: 'crm', set: OPPORTUNITY_FIELD_SET }],
    adminForms: (manifest.adminForms ?? []).map((form) => ({ moduleId: 'crm', form })),
    formOverrides: overrides.map((override) => ({ moduleId: 'acme', override })),
    inputControls: [],
    hookableActions,
    moduleDependencies: { crm: [], acme: ['crm'] },
    permissionCodes: (manifest.permissions ?? []).map((permission) => permission.code),
    origins: { crm: 'core', acme: 'deployment' },
    installedPackageNames: {},
  });
  const registry = new CommandHookRegistry();
  if (hooks.length > 0) registry.register('acme', hooks);
  registry.seal({ hookableActions, moduleDependencies: { crm: [], acme: ['crm'] }, commandHookOrder: {}, buyerSelfServiceActions: [] });
  registry.useFieldRuleCheck(forms);
  return harness(registry, { defaultAssignee });
}

async function refusal(run: Promise<unknown>): Promise<{ statusCode?: number; code?: string; details?: unknown }> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error, 'the write was expected to be refused').not.toBeNull();
  return error as { statusCode?: number; code?: string; details?: unknown };
}

const LONG_TITLE = 'Fleet renewal for the whole of 2027';

describe('a deployment’s tightened opportunity rules bind every writer', () => {
  it('refuses an operator create over the cap, writing nothing', async () => {
    const h = ruled();
    const error = await refusal(asAdmin(() => h.service.create({ ...createBody, title: LONG_TITLE } as never)));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'title', code: 'too_long' })]);
    // The bus rolled the Command back: no entry and no outbox row. (The
    // in-memory EntityManager keeps what `run` created; a real one rolls it back.)
    expect(h.audits).toEqual([]);
    expect(h.outbox()).toEqual([]);
  });

  it('refuses an edit that sets the title over the cap', async () => {
    const h = ruled();
    const opportunity = seed(h.em);
    const error = await refusal(asAdmin(() => h.service.update(opportunity.id, { title: LONG_TITLE } as never, null)));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(h.audits).toEqual([]);
  });

  it('is not retroactive: a stored title over the cap stays, and an edit of another field goes through', async () => {
    const h = ruled();
    const opportunity = seed(h.em);
    opportunity.title = LONG_TITLE;
    await asAdmin(() => h.service.update(opportunity.id, { expectedCloseDate: '2027-03-31' } as never, null));
    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);
  });

  it('holds the automatic creation to the title rule, and does not lose the refusal: it is logged, the Sales Rep is told, and the subscriber completes (D-300.60)', async () => {
    const REP = '00000000-0000-4000-8000-0000001930d1';
    const DOCUMENT = '00000000-0000-4000-8000-0000001930aa';
    const h = ruled([], REP);
    const outcome = await withSystemScope('crm unit test: automatic creation', () =>
      h.service.createForDocument({
        title: `ZAM/2026/000193 — ${LONG_TITLE}`,
        organizationId: ORG,
        currency: 'PLN',
        salesChannelId: null,
        source: 'order',
        document: { kind: 'order', id: DOCUMENT },
      }),
    );
    expect(outcome).toBe('refused-by-field-rule');
    expect(h.audits).toEqual([]);
    expect(h.warnings).toEqual([
      {
        fields: expect.objectContaining({
          outcome: 'refused-by-field-rule',
          organizationId: ORG,
          documentKind: 'order',
          documentId: DOCUMENT,
          details: [expect.objectContaining({ path: 'title', code: 'too_long' })],
        }),
        message: expect.stringContaining('field rule'),
      },
    ]);
    expect(h.refusalNotices).toEqual([
      { organizationId: ORG, assignedAdminUserId: REP, document: { kind: 'order', id: DOCUMENT } },
    ]);
  });

  it('never asks the automatic creation for a permission: the derived title is no actor’s change (D-300.60)', async () => {
    const h = ruled([], null, [{ target: 'opportunity.title', writePermission: 'crm:configure', reason: 'Titles are set by the office.' }]);
    const created = await withSystemScope('crm unit test: automatic creation', () =>
      h.service.createForDocument({
        title: 'ZAM/2026/000193',
        organizationId: ORG,
        currency: 'PLN',
        salesChannelId: null,
        source: 'order',
        document: { kind: 'order', id: '00000000-0000-4000-8000-0000001930ac' },
      }),
    );
    expect(created).toMatchObject({ id: expect.any(String) });
  });

  it('never refuses a create for a value mode it defaulted, under a writePermission on it (review bug)', async () => {
    const guarded: FieldOverride = { target: 'opportunity.valueMode', writePermission: 'crm:configure', reason: 'Only the office sets how a value counts.' };
    const h = ruled([], null, [guarded]);
    await asAdmin(() => h.service.create({ ...createBody } as never));
    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.create']);
    const chose = ruled([], null, [guarded]);
    const error = await refusal(asAdmin(() => chose.service.create({ ...createBody, valueMode: 'computed' } as never)));
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
  });

  it('saves a slot slice alone: no field changes, so neither a stored over-cap title nor a guarded channel refuses it, and the hook gets its slice', async () => {
    const slices: unknown[] = [];
    const hook: CommandHookEntry = {
      id: 'erp-slot',
      on: OPPORTUNITY_HOOKABLE_ACTIONS.update,
      phase: 'beforeCommit',
      handler: async (ctx) => {
        slices.push(ctx.extension);
      },
    };
    const h = ruled([], null, [TITLE_OVERRIDE, CHANNEL_OVERRIDE], [hook]);
    const opportunity = seed(h.em);
    opportunity.title = LONG_TITLE;
    opportunity.salesChannelId = '00000000-0000-4000-8000-0000001930c1';
    await asAdmin(() => h.service.update(opportunity.id, {} as never, null, { extensions: { acme: { erpCode: 'E-1' } } }));
    expect(slices).toEqual([{ erpCode: 'E-1' }]);
    expect(h.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);
  });

  it('refuses an operator without the permission a changed guarded field asks for, with 403', async () => {
    const h = ruled();
    const opportunity = seed(h.em);
    const error = await refusal(
      asAdmin(() => h.service.update(opportunity.id, { salesChannelId: '00000000-0000-4000-8000-0000001930c1' } as never, null)),
    );
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    expect(error.details).toEqual([expect.objectContaining({ path: 'salesChannelId', permission: 'crm:configure' })]);
  });

  it('lets an operator holding it through, and never asks it of the system actor', async () => {
    const granted = ruled(['crm:configure']);
    const opportunity = seed(granted.em);
    await asAdmin(() => granted.service.update(opportunity.id, { salesChannelId: '00000000-0000-4000-8000-0000001930c1' } as never, null));
    expect(granted.audits.map((entry) => entry.action)).toEqual(['crm.opportunity.update']);

    const system = ruled();
    const created = await withSystemScope('crm unit test: automatic creation', () =>
      system.service.createForDocument({
        title: 'ZAM/2026/000193',
        organizationId: ORG,
        currency: 'PLN',
        salesChannelId: '00000000-0000-4000-8000-0000001930c1',
        source: 'order',
        document: { kind: 'order', id: '00000000-0000-4000-8000-0000001930ab' },
      }),
    );
    expect(created).toMatchObject({ id: expect.any(String) });
  });
});
