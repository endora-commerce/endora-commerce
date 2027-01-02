import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { MergeHostImplementation, MergeParticipant, MergePreviewInput, ModuleManifest, RecordMergeRecord } from '@endora-commerce/contracts';
import { mergeDeclarationsFrom } from './declarations.js';
import { RecordMergeRegistry } from './registry.js';
import { PlatformRecordMergeService } from './service.js';

/**
 * `specs/192-organization-merge/` FR-002, FR-026, FR-070, R-9 — the aggregated
 * preview: the host's answer, every present participant's, an unresolvable
 * conflict as a refusal naming the participant, a participant whose module is
 * off neither called nor shown, and the completeness twin's modules.
 */

function manifest(id: string, merge: ModuleManifest['merge']): ModuleManifest {
  return { id, name: id, description: id, version: '1.0.0', dependencies: [], merge } as unknown as ModuleManifest;
}

const host: MergeHostImplementation<'organization'> = {
  host: 'organization',
  preview: async () => ({
    refusals: [],
    fields: [{ code: 'name', survivor: 'A', loser: 'B', default: 'survivor' }],
    customFields: [],
    counts: { 'OrganizationInvitation.organizationId': 1 },
    warnings: [],
  }),
  applyStructureBatch: async () => ({ moved: 0 }),
  finalize: async () => {},
};

function service(options: {
  present: Set<string>;
  called: string[];
  inputs?: Map<string, MergePreviewInput>;
  hostInputs?: unknown[];
  narrows?: ReadonlySet<string>;
  /** Participants that answer `countsNarrowedFor`, and what; every question is logged in `asked`. */
  narrowsRecordFor?: ReadonlyMap<string, boolean>;
  asked?: string[];
  /** The modules with an open step in an earlier merge into the loser. */
  openSteps?: string[];
}) {
  const participant = (moduleId: string, conflict?: { code: string; resolution: string }): MergeParticipant<'organization'> => ({
    host: 'organization',
    preview: async (input) => {
      options.called.push(moduleId);
      options.inputs?.set(moduleId, input);
      return {
        counts: { [`${moduleId}.organizationId`]: 2 },
        conflicts: conflict ? [conflict] : [],
        warnings: [],
        refusals: [],
        ...(options.narrows?.has(moduleId) ? { narrowed: true as const } : {}),
      };
    },
    applyBatch: async () => ({ moved: 0 }),
    ...(options.narrowsRecordFor?.has(moduleId)
      ? {
          countsNarrowedFor: async (viewer: { readonly adminUserId: string }) => {
            options.asked?.push(`${moduleId}:${viewer.adminUserId}`);
            return options.narrowsRecordFor!.get(moduleId)!;
          },
        }
      : {}),
  });
  const declared = (moduleId: string) =>
    manifest(moduleId, {
      participates: [
        {
          host: 'organization',
          key: moduleId,
          phase: 'records',
          references: [{ entity: 'X', property: 'organizationId', disposition: 're_point' }],
        },
      ],
    });
  const registry = new RecordMergeRegistry();
  registry.registerHost('organizations', {
    ...host,
    preview: async (input) => {
      options.hostInputs?.push(input);
      return host.preview(input);
    },
  });
  registry.registerParticipant('orders', 'organization', 'orders', participant('orders', { code: 'external-reference-clash', resolution: 'unresolvable' }));
  registry.registerParticipant('carts', 'organization', 'carts', participant('carts', { code: 'buying-for-self', resolution: 'cleared' }));
  registry.registerParticipant('crm', 'organization', 'crm', participant('crm'));
  registry.seal({
    declarations: mergeDeclarationsFrom([
      manifest('organizations', { hosts: [{ type: 'organization' }] }),
      declared('orders'),
      declared('carts'),
      declared('crm'),
    ]),
  });
  const em = { fork: () => em, findOne: async () => null, execute: async () => (options.openSteps ? [{ id: 'earlier', module_ids: options.openSteps }] : []) } as unknown as EntityManager;
  return new PlatformRecordMergeService({
    emFactory: () => em,
    registry,
    isPresent: (moduleId) => options.present.has(moduleId),
    coverage: () => ({
      findings: [
        { kind: 'undeclared-reference', moduleId: 'invoices', entity: 'Invoice', property: 'organizationId', host: 'organization', message: '' },
        { kind: 'undeclared-reference', moduleId: 'returns', entity: 'ReturnCase', property: 'organizationId', host: 'organization', message: '' },
      ],
      uncoveredModules: ['invoices', 'returns'],
      sites: 2,
    }),
    enqueue: async () => {},
    publishChanged: async () => {},
  });
}

describe('PlatformRecordMergeService.preview', () => {
  it('aggregates the host and the present participants, and refuses on an unresolvable conflict naming the participant', async () => {
    const called: string[] = [];
    const preview = await service({ present: new Set(['organizations', 'orders', 'carts', 'crm', 'invoices']), called }).preview(
      'organization',
      '00000000-0000-4000-8000-0000000000e1',
      '00000000-0000-4000-8000-0000000000e2',
    );
    expect(preview.fields.map((f) => f.code)).toEqual(['name']);
    expect(preview.participants.map((p) => p.moduleId)).toEqual(['organizations', 'carts', 'crm', 'orders']);
    expect(preview.refusals).toEqual([
      { code: 'RECORD_MERGE_PARTICIPANT_CONFLICT', details: { module: 'orders', conflict: 'external-reference-clash' } },
      { code: 'RECORD_MERGE_PARTICIPATION_INCOMPLETE', details: { modules: ['invoices'], references: [{ module: 'invoices', entity: 'Invoice', property: 'organizationId' }] } },
    ]);
    expect(preview.incomplete).toEqual(['invoices']);
  });

  it('neither calls nor shows a participant whose module is off (FR-070)', async () => {
    const called: string[] = [];
    const preview = await service({ present: new Set(['organizations', 'carts']), called }).preview(
      'organization',
      '00000000-0000-4000-8000-0000000000e1',
      '00000000-0000-4000-8000-0000000000e2',
    );
    expect(called).toEqual(['carts']);
    expect(preview.participants.map((p) => p.moduleId)).toEqual(['organizations', 'carts']);
    expect(preview.incomplete).toEqual([]);
    expect(preview.refusals).toEqual([]);
  });

  it('names the switched-off modules an earlier merge waits for, and none when it waits for no such module', async () => {
    const refusalsWith = async (openSteps: string[]) =>
      (
        await service({ present: new Set(['organizations', 'carts']), called: [], openSteps }).preview(
          'organization',
          '00000000-0000-4000-8000-0000000000e1',
          '00000000-0000-4000-8000-0000000000e2',
        )
      ).refusals;
    expect(await refusalsWith(['carts', 'crm', 'orders'])).toEqual([
      { code: 'RECORD_MERGE_ALREADY_RUNNING', details: { mergeId: 'earlier', code: 'module_off', modules: ['crm', 'orders'] } },
    ]);
    expect(await refusalsWith(['carts'])).toEqual([{ code: 'RECORD_MERGE_ALREADY_RUNNING', details: { mergeId: 'earlier' } }]);
  });

  it('forwards a viewer to every participant and never to the host (issue #2071)', async () => {
    const inputs = new Map<string, MergePreviewInput>();
    const hostInputs: unknown[] = [];
    await service({ present: new Set(['organizations', 'orders', 'carts', 'crm']), called: [], inputs, hostInputs }).preview(
      'organization',
      '00000000-0000-4000-8000-0000000000e1',
      '00000000-0000-4000-8000-0000000000e2',
      { viewer: { adminUserId: '00000000-0000-4000-8000-0000000000a1' } },
    );
    expect([...inputs.keys()].sort()).toEqual(['carts', 'crm', 'orders']);
    for (const input of inputs.values()) expect(input.viewer).toEqual({ adminUserId: '00000000-0000-4000-8000-0000000000a1' });
    expect(hostInputs).toEqual([{ survivorId: '00000000-0000-4000-8000-0000000000e1', loserId: '00000000-0000-4000-8000-0000000000e2' }]);
  });

  it('passes no viewer key at all when the caller names none (issue #2071)', async () => {
    const inputs = new Map<string, MergePreviewInput>();
    await service({ present: new Set(['organizations', 'orders', 'carts', 'crm']), called: [], inputs }).preview(
      'organization',
      '00000000-0000-4000-8000-0000000000e1',
      '00000000-0000-4000-8000-0000000000e2',
    );
    expect(inputs.size).toBe(3);
    for (const input of inputs.values()) expect('viewer' in input).toBe(false);
  });

  it('carries a participant\'s narrowed flag into the answer, and adds none for the others (issue #2071)', async () => {
    const preview = await service({
      present: new Set(['organizations', 'orders', 'carts', 'crm']),
      called: [],
      narrows: new Set(['crm']),
    }).preview('organization', '00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000e2', {
      viewer: { adminUserId: '00000000-0000-4000-8000-0000000000a1' },
    });
    const byModule = new Map(preview.participants.map((p) => [p.moduleId, p]));
    expect(byModule.get('crm')?.narrowed).toBe(true);
    for (const moduleId of ['organizations', 'carts', 'orders']) expect('narrowed' in byModule.get(moduleId)!).toBe(false);
  });
});

describe('PlatformRecordMergeService.narrowForViewer (issue #2071)', () => {
  const VIEWER = { adminUserId: '00000000-0000-4000-8000-0000000000a1' };
  const step = (moduleId: string, key: string, movedCount: number): RecordMergeRecord['steps'][number] => ({
    moduleId,
    key,
    phase: 'records',
    state: 'done',
    movedCount,
    deferredReason: null,
    lastErrorCode: null,
    trailing: false,
  });
  const record = (id: string): RecordMergeRecord => ({
    id,
    hostType: 'organization',
    survivorId: '00000000-0000-4000-8000-0000000000e1',
    loserId: '00000000-0000-4000-8000-0000000000e2',
    state: 'completed',
    version: 2,
    source: null,
    actorKind: 'admin',
    actorAdminUserId: null,
    startedAt: '2026-12-16T10:00:00.000Z',
    completedAt: '2026-12-16T10:01:00.000Z',
    cancelledAt: null,
    needsAttentionAt: null,
    lastErrorCode: null,
    fieldChoices: {},
    customFieldChoices: {},
    steps: [step('organizations', '__host_structure', 1), step('crm', 'crm', 4), step('orders', 'orders', 7)],
  });

  it('names a narrowing participant\'s step without its moved count, asks it once per call, and leaves the other steps as they are', async () => {
    const asked: string[] = [];
    const merges = service({
      present: new Set(['organizations', 'orders', 'carts', 'crm']),
      called: [],
      narrowsRecordFor: new Map([['crm', true], ['orders', false]]),
      asked,
    });
    const [first, second] = await merges.narrowForViewer([record('00000000-0000-4000-8000-0000000000f1'), record('00000000-0000-4000-8000-0000000000f2')], VIEWER);
    for (const narrowed of [first!, second!]) {
      const crm = narrowed.steps.find((s) => s.moduleId === 'crm')!;
      expect('movedCount' in crm).toBe(false);
      expect(crm.narrowed).toBe(true);
      expect(crm.state).toBe('done');
      expect(narrowed.steps.find((s) => s.moduleId === 'orders')).toEqual(step('orders', 'orders', 7));
      expect(narrowed.steps.find((s) => s.moduleId === 'organizations')).toEqual(step('organizations', '__host_structure', 1));
    }
    expect(asked.sort()).toEqual(['crm:00000000-0000-4000-8000-0000000000a1', 'orders:00000000-0000-4000-8000-0000000000a1']);
  });

  it('answers the records unchanged when no participant narrows for the viewer', async () => {
    const records = [record('00000000-0000-4000-8000-0000000000f1')];
    const merges = service({ present: new Set(['organizations', 'orders', 'carts', 'crm']), called: [], narrowsRecordFor: new Map([['crm', false]]) });
    expect(await merges.narrowForViewer(records, VIEWER)).toEqual(records);
  });

  it('does not ask a participant whose module is off (Principle XVII)', async () => {
    const asked: string[] = [];
    const merges = service({ present: new Set(['organizations', 'orders']), called: [], narrowsRecordFor: new Map([['crm', true]]), asked });
    const [narrowed] = await merges.narrowForViewer([record('00000000-0000-4000-8000-0000000000f1')], VIEWER);
    expect(asked).toEqual([]);
    expect(narrowed!.steps.find((s) => s.moduleId === 'crm')).toEqual(step('crm', 'crm', 4));
  });
});
