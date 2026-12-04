/**
 * `specs/193-admin-form-extensions/` WP-E4, T050 (FR-003, FR-041, FR-081,
 * I-5; `contracts/field-rules.md` §2, `form-field-declaration.md` §4).
 *
 * The opportunity field set agrees with the admin create and update bodies,
 * and every writer `crm` registers with `ctx.fieldSets` is proven by its own
 * Command — run for real, through `OpportunityService` on a real `CommandBus`,
 * with the result the bus answered: the Command is that action's, supplies hook
 * data, and the writer's projection of that hook data returns every key it
 * claims to write. That a deployment's tightened rule, sealed into a real
 * `FormRegistry`, binds those same Commands is
 * `backend/test/unit/crm/opportunity-field-rules.test.ts`'s: it composes the
 * host, which a package test may not.
 */
import { describe, expect, it } from 'vitest';
import {
  AdminCreateOpportunityBodySchema,
  AdminUpdateOpportunityBodySchema,
  OPPORTUNITY_FIELD_SET,
  OPPORTUNITY_FORMS,
  OPPORTUNITY_HOOKABLE_ACTIONS,
} from '@endora-commerce/contracts';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { expectFieldSetMatchesSchemas, expectFieldSetWriters } from '@endora-commerce/test-kit/forms';
import { manifest } from '../../manifest.js';
import { ORG, SENTINEL, asAdmin, createBody, harness as harnessOver, seed } from '../services/opportunity-service.testing.js';
import { opportunityFieldSetRegistration } from './opportunity-field-set.js';

const hookableActions = (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'crm', ...declaration }));

/** The service on a bus with `crm`'s hookable actions and no hook. */
const harness = () => harnessOver(sealedCommandHookRegistry({ hookableActions, moduleDependencies: {}, hooks: [] }));

/** The Command of `action` the code ran, and what the bus answered for it. */
function ran(h: ReturnType<typeof harness>, action: string) {
  const seen = h.commands.find((candidate) => candidate.command.action === action);
  expect(seen, action).toBeDefined();
  return { command: seen!.command, result: seen!.result };
}

const writerOf = (action: string) => opportunityFieldSetRegistration.writers.find((writer) => writer.on.action === action)!;

describe('OPPORTUNITY_FIELD_SET agrees with the admin write bodies (FR-003)', () => {
  it('matches the create and the update body schemas', () => {
    expectFieldSetMatchesSchemas(OPPORTUNITY_FIELD_SET, {
      create: AdminCreateOpportunityBodySchema,
      update: AdminUpdateOpportunityBodySchema,
    });
  });
});

describe('the writers crm registers (T050, I-5)', () => {
  it('lists the two hookable actions, on the refs the manifest declares', () => {
    expect(opportunityFieldSetRegistration.set).toBe(OPPORTUNITY_FIELD_SET);
    expect(opportunityFieldSetRegistration.writers.map((writer) => writer.on)).toEqual([
      OPPORTUNITY_HOOKABLE_ACTIONS.create,
      OPPORTUNITY_HOOKABLE_ACTIONS.update,
    ]);
    const declared = new Set((manifest.hookableActions ?? []).map((declaration) => declaration.action));
    for (const writer of opportunityFieldSetRegistration.writers) {
      expect(writer.ruleCheckOnly, writer.on.action).toBeUndefined();
      expect(declared.has(writer.on.action), writer.on.action).toBe(true);
    }
  });

  it('projects what each writer writes, from its own Command', async () => {
    const h = harness();
    const id = await asAdmin(() => h.service.create(createBody as never));
    await asAdmin(() => h.service.update(id, { title: `${SENTINEL}NEW`, expectedCloseDate: '2026-12-31' } as never, null));
    expectFieldSetWriters(opportunityFieldSetRegistration, {
      'crm.opportunity.create': ran(h, 'crm.opportunity.create'),
      'crm.opportunity.update': ran(h, 'crm.opportunity.update'),
    });
  });

  it('a create projects every value the create set, and names as changed only the non-empty ones it did not default', async () => {
    const h = harness();
    await asAdmin(() => h.service.create({ ...createBody, expectedCloseDate: '2027-01-15' } as never));
    const { command, result } = ran(h, 'crm.opportunity.create');
    expect(writerOf('crm.opportunity.create').project(command.hookData!(result as never))).toEqual({
      // `valueMode` is stored on every create, `'manual'` by default: a value
      // the create defaulted is not the actor's change (the D-300.31 pattern),
      // so a `writePermission` on it never refuses a create that left it alone.
      changed: ['title', 'organizationId', 'currency', 'customerAccountId', 'manualValue', 'expectedCloseDate', 'description'],
      after: {
        title: `${SENTINEL}TITLE`,
        organizationId: ORG,
        currency: 'PLN',
        customerAccountId: createBody.customerAccountId,
        salesChannelId: null,
        assignedAdminUserId: null,
        valueMode: 'manual',
        manualValue: '193.19',
        expectedCloseDate: '2027-01-15',
        description: `${SENTINEL}DESCRIPTION`,
      },
    });
  });

  it('names a value mode the create chose as changed', async () => {
    const h = harness();
    await asAdmin(() => h.service.create({ ...createBody, valueMode: 'computed' } as never));
    const { command, result } = ran(h, 'crm.opportunity.create');
    const projected = writerOf('crm.opportunity.create').project(command.hookData!(result as never)) as unknown as { changed: string[] };
    expect(projected.changed).toContain('valueMode');
  });

  it('an update names only what changed among what it writes', async () => {
    const h = harness();
    const opportunity = seed(h.em);
    await asAdmin(() => h.service.update(opportunity.id, { description: 'Renewal of the whole fleet', tagIds: [] } as never, null));
    const { command, result } = ran(h, 'crm.opportunity.update');
    expect(writerOf('crm.opportunity.update').project(command.hookData!(result as never))).toMatchObject({
      after: { description: 'Renewal of the whole fleet', title: `${SENTINEL}TITLE` },
      // `tags` changed too, and is no key this writer writes.
      changed: ['description'],
    });
  });

  it('the custom-field write of the port changes no field of the set', async () => {
    const h = harness();
    const opportunity = seed(h.em);
    await asAdmin(() => h.service.setCustomFieldValues(opportunity.id, async (bag) => ({ ...bag, tier: 'gold' }), null));
    const { command, result } = ran(h, 'crm.opportunity.update');
    expect(writerOf('crm.opportunity.update').project(command.hookData!(result as never))).toMatchObject({ changed: [] });
  });
});

describe('the manifest declares the field set and its forms (FR-080)', () => {
  it('declares the field set and both admin forms', () => {
    expect(manifest.fieldSets).toEqual([OPPORTUNITY_FIELD_SET]);
    expect(manifest.adminForms).toEqual([OPPORTUNITY_FORMS.create, OPPORTUNITY_FORMS.edit]);
  });

  it('declares no buyer self-service action: every Opportunity write is an operator’s or the system’s', () => {
    expect(manifest.buyerSelfServiceActions ?? []).toEqual([]);
  });
});
