import { describe, expect, it } from 'vitest';
import type { UrlAddressSource } from '@endora-commerce/contracts';
import { PENDING_ALL, pendingChannel, type ReconcileState } from '../services/address-reconcile.js';
import { pendingMembers, RECONCILE_DRAIN_JOB, RECONCILE_PERIODIC_JOB, ReconcileScheduler, RECONCILE_DELAY_MS, runReconcileJob, type ReconcileQueue } from './reconcile.worker.js';

/**
 * `specs/213-url-redirects/` T089a — the fast path's producer reads the ids an event may have moved
 * from the owner's own source (`changedIds`), never from the payload itself (principle I): an event
 * that cannot move an address queues nothing, named ids reconcile only those entities (and their
 * dependents, through the drain's `addressesOf`), and a source that cannot say reconciles the whole
 * type, as before.
 */

const EVENT = 'owner.changed.v1';
const PAYLOAD = { eventId: 'e-1', occurredAt: '2026-12-20T00:00:00.000Z', kind: 'x' };

function source(changedIds?: UrlAddressSource['changedIds']): UrlAddressSource {
  return {
    entityType: 'cms_page',
    changeEvents: [EVENT],
    tracksMoves: true,
    compileAddresses: async () => new Map(),
    visibleAddress: async () => null,
    classifyPaths: async () => new Map(),
    resolveKeys: async () => new Map(),
    visibleToAdmin: async () => new Set(),
    missing: async () => new Set(),
    formerAddresses: async () => ({ items: [], next: null }),
    addressesOf: async () => [],
    listAddresses: async () => ({ items: [], next: null }),
    ...(changedIds === undefined ? {} : { changedIds }),
  };
}

function harness() {
  const pending = new Map<string, Set<string>>();
  const jobs: Array<{ name: string; data: unknown; options: Record<string, unknown> }> = [];
  const state: ReconcileState = {
    addPending: async (type, ids) => {
      if (ids.length === 0) return;
      const set = pending.get(type) ?? new Set<string>();
      for (const id of ids) set.add(id);
      pending.set(type, set);
    },
    popPending: async () => [],
    markBaseline: async () => undefined,
    needsBaseline: async () => false,
    clearBaseline: async () => undefined,
  };
  const queue: ReconcileQueue = {
    add: async (name, data, options) => {
      jobs.push({ name, data, options });
      return {};
    },
    upsertJobScheduler: async () => undefined,
    close: async () => undefined,
  };
  const warnings: string[] = [];
  const scheduler = new ReconcileScheduler({ queue: () => queue, state, log: { warn: (_obj, msg) => warnings.push(msg) } });
  return { scheduler, pending, jobs, warnings };
}

describe('the fast path reads changed ids from the owner (213 T089a)', () => {
  it('asks for the whole type when the source does not say which ids an event names', () => {
    expect(pendingMembers(source(), EVENT, PAYLOAD)).toEqual([PENDING_ALL]);
  });

  it('asks for the whole type when the source answers so', () => {
    expect(pendingMembers(source(() => '*'), EVENT, PAYLOAD)).toEqual([PENDING_ALL]);
  });

  it('asks for nothing when the source answers that the event cannot move an address', () => {
    expect(pendingMembers(source(() => []), EVENT, PAYLOAD)).toEqual([]);
  });

  it('asks for the named ids, once each, and hands the source the event and its payload', () => {
    const seen: unknown[] = [];
    const named = source((event, payload) => {
      seen.push([event, payload]);
      return ['p-1', 'p-2', 'p-1'];
    });
    expect(pendingMembers(named, EVENT, PAYLOAD)).toEqual(['p-1', 'p-2']);
    expect(seen).toEqual([[EVENT, PAYLOAD]]);
  });

  it('asks for one channel when the source answers that every entity on it may have moved (issue #2966)', () => {
    expect(pendingMembers(source(() => ({ channelId: 'c-1' })), EVENT, PAYLOAD)).toEqual([pendingChannel('c-1')]);
    expect(pendingMembers(source(() => ({ channelId: '' })), EVENT, PAYLOAD)).toEqual([PENDING_ALL]);
    expect(pendingMembers(source(() => ({}) as never), EVENT, PAYLOAD)).toEqual([PENDING_ALL]);
  });

  it('asks for the whole type when the source fails to answer, or answers something else', () => {
    const failing = source(() => {
      throw new Error('owner could not read its payload');
    });
    expect(pendingMembers(failing, EVENT, PAYLOAD)).toEqual([PENDING_ALL]);
    expect(pendingMembers(source(() => 'p-1' as never), EVENT, PAYLOAD)).toEqual([PENDING_ALL]);
    expect(pendingMembers(source(() => [7] as never), EVENT, PAYLOAD)).toEqual([PENDING_ALL]);
  });
});

describe('the reconcile scheduler (213 T089, T089a)', () => {
  it('adds the named ids to the pending set and asks for one de-duplicated drain', async () => {
    const h = harness();
    await h.scheduler.changed('cms_page', ['p-1']);
    expect([...(h.pending.get('cms_page') ?? [])]).toEqual(['p-1']);
    expect(h.jobs).toEqual([
      { name: 'drain', data: { entityType: 'cms_page' }, options: { delay: RECONCILE_DELAY_MS, deduplication: { id: 'reconcile:cms_page', keepLastIfActive: true } } },
    ]);
  });

  it('queues nothing for a change that names no id', async () => {
    const h = harness();
    await h.scheduler.changed('cms_page', []);
    expect(h.pending.size).toBe(0);
    expect(h.jobs).toEqual([]);
  });

  it('asks for the whole type when no ids are given', async () => {
    const h = harness();
    await h.scheduler.changed('cms_page');
    expect([...(h.pending.get('cms_page') ?? [])]).toEqual([PENDING_ALL]);
    expect(h.jobs).toHaveLength(1);
  });
});

describe('runReconcileJob (213 T150)', () => {
  it('asks again for the failed compiles with the periodic pass, and not with a drain', async () => {
    const log: string[] = [];
    const service = { periodic: async () => void log.push('periodic'), drain: async (type: string) => void log.push(`drain ${type}`) } as never;
    const retry = async () => void log.push('retry');
    await runReconcileJob(service, { name: RECONCILE_PERIODIC_JOB, data: {} }, retry);
    await runReconcileJob(service, { name: RECONCILE_DRAIN_JOB, data: { entityType: 'cms_page' } }, retry);
    expect(log).toEqual(['retry', 'periodic', 'drain cms_page']);
  });
});
