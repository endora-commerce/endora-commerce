import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrganizationMergePreview, RecordMergeRecord } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { RecordMergeService } from '@endora-commerce/platform/kernel';
import { ORGANIZATION_AUDIT_KEYS } from '../services/organization-audit-state.js';
import { OrganizationMergeService } from './organization-merge-service.js';

/**
 * Issue #2071 — the Organization merge counts what its caller may see. The route names the
 * viewer; the service hands it to the aggregated preview, the start counts what that preview
 * showed, and the start's audit entry names the participants whose counts were narrowed
 * (`participantCountsNarrowed`) only when one was, so an unrestricted start records what it always
 * recorded. A merge record read by a viewer goes through the platform's narrowing.
 */

const SURVIVOR = '00000000-0000-4000-8000-0000000020a1';
const LOSER = '00000000-0000-4000-8000-0000000020a2';
const VIEWER = { adminUserId: '00000000-0000-4000-8000-0000000020ad' };

function organization(id: string) {
  return {
    id,
    name: `Org ${id.slice(-2)}`,
    status: 'active',
    isPersonal: false,
    path: `/${id}/`,
    parentId: null,
    vatStatus: 'vat_payer',
    registeredAddress: { street: 'x', city: 'y', postalCode: '00-001', country: 'PL' },
    orderConfirmationEmails: [],
    customFieldValues: {},
    taxId: null,
    mergedIntoOrganizationId: null,
    deletedAt: null,
  };
}

function preview(participants: OrganizationMergePreview['participants']): OrganizationMergePreview {
  return { refusals: [], fields: [], customFields: [], participants, incomplete: [] } as OrganizationMergePreview;
}

const participant = (moduleId: string, counts: Record<string, number>, narrowed?: true) => ({
  moduleId,
  key: moduleId,
  phase: 'records',
  counts,
  conflicts: [],
  warnings: [],
  ...(narrowed ? { narrowed } : {}),
});

function harness(answer: OrganizationMergePreview) {
  const previews: unknown[][] = [];
  const narrowings: unknown[][] = [];
  const audits: Array<Record<string, unknown> | null | undefined> = [];
  const record = { id: '00000000-0000-4000-8000-0000000020ff' } as RecordMergeRecord;
  const recordMerge = {
    preview: async (...args: unknown[]) => {
      previews.push(args);
      return answer;
    },
    begin: async () => record,
    announce: async () => {},
    get: async () => null,
    narrowForViewer: async (...args: unknown[]) => {
      narrowings.push(args);
      return [{ ...record, narrowedFor: (args[1] as { adminUserId: string }).adminUserId }];
    },
  } as unknown as RecordMergeService;
  const em = {
    execute: async () => [],
    findOne: async (_entity: unknown, where: { id: string }) => organization(where.id),
  } as unknown as EntityManager;
  const service = new OrganizationMergeService({
    emFactory: () => em,
    recordMerge: () => recordMerge,
    commandBus: {
      run: async <T>(command: Command<T>): Promise<T> => {
        const outcome = (await command.run({ em, actor: { kind: 'admin', actorAdminUserId: VIEWER.adminUserId } } as never)) as {
          result: T;
          after?: Record<string, unknown> | null;
        };
        audits.push(outcome.after);
        return outcome.result;
      },
    },
  });
  return { service, previews, narrowings, audits, record };
}

describe('OrganizationMergeService — what the caller sees (issue #2071)', () => {
  it('hands the viewer to the aggregated preview, and names none when the caller does not', async () => {
    const h = harness(preview([]));
    await h.service.preview(SURVIVOR, LOSER, { viewer: VIEWER });
    await h.service.preview(SURVIVOR, LOSER);
    expect(h.previews).toEqual([
      ['organization', SURVIVOR, LOSER, { viewer: VIEWER }],
      ['organization', SURVIVOR, LOSER],
    ]);
  });

  it('starts from the viewer\'s preview, records the counts it showed, and names the narrowed participants, sorted', async () => {
    const h = harness(
      preview([
        participant('orders', { 'Order.organizationId': 4 }),
        participant('price_lists', { 'PriceBook.organizationId': 2 }, true),
        participant('catalog', { 'Product.allowedOrganizationIds': 1, 'ProductChannelScope.allowedOrganizationIds': 0 }, true),
      ]),
    );
    await h.service.start(SURVIVOR, { loserId: LOSER, acknowledgeIrreversible: true, viewer: VIEWER });
    expect(h.previews).toEqual([['organization', SURVIVOR, LOSER, { viewer: VIEWER }]]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      participantCounts: { orders: 4, price_lists: 2, catalog: 1 },
      participantCountsNarrowed: ['catalog', 'price_lists'],
    });
    for (const key of Object.keys(h.audits[0]!)) expect(ORGANIZATION_AUDIT_KEYS.has(key), key).toBe(true);
  });

  it('writes no participantCountsNarrowed key when no participant narrowed', async () => {
    const h = harness(preview([participant('catalog', { 'Product.allowedOrganizationIds': 3 })]));
    await h.service.start(SURVIVOR, { loserId: LOSER, acknowledgeIrreversible: true });
    expect(h.previews).toEqual([['organization', SURVIVOR, LOSER]]);
    expect(h.audits[0]).toMatchObject({ participantCounts: { catalog: 3 } });
    expect('participantCountsNarrowed' in h.audits[0]!).toBe(false);
  });

  it('reads merge records through the platform\'s narrowing for a viewer, and unchanged without one', async () => {
    const h = harness(preview([]));
    const records = [h.record];
    expect(await h.service.forViewer(records, undefined)).toBe(records);
    expect(h.narrowings).toEqual([]);
    const narrowed = await h.service.forViewer(records, VIEWER);
    expect(h.narrowings).toEqual([[records, VIEWER]]);
    expect(narrowed).toEqual([{ ...h.record, narrowedFor: VIEWER.adminUserId }]);
  });
});
