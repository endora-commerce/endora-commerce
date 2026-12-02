import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  FORM_LAYOUT_CHANGED_CHANNEL,
  defineAdminForm,
  defineFieldSet,
  type FormLayoutOverrideRow,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { sealedFormRegistry, type SealedFormRegistry } from '@endora-commerce/test-kit/forms';
import type { FormLayoutWriteResult } from '../commands/form-layout-commands.js';
import { FORM_LAYOUT_CACHE_TTL_MS, FormLayoutOverrideCache, type FormLayoutSubscriber } from './form-layout-cache.js';
import { FormLayoutService } from './form-layout.service.js';

/**
 * `specs/193-admin-form-extensions/` WP-L1 T059 (FR-097,
 * `contracts/operator-form-layout.md` §4): after a committed layout write the
 * local cache drops, `b2b:form-layout:changed` is published, and a second
 * process's effective-forms memo changes. A lost subscription is bounded by the
 * TTL. Two "processes" share one table and one in-memory pub/sub.
 */

const SET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [{ key: 'note', type: 'string', required: false, accepts: ['label'] }],
});
const EDIT = defineAdminForm({ id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['note'] }] });

function registry(layer: () => FormLayoutOverrideCache): SealedFormRegistry {
  return sealedFormRegistry({
    fieldSets: [{ moduleId: 'widgets', set: SET }],
    adminForms: [{ moduleId: 'widgets', form: EDIT }],
    origins: { widgets: 'core', custom_fields: 'core' },
    operatorLayer: layer,
  });
}

/** One Redis, in memory: every subscriber that subscribed hears every publish. */
class PubSub {
  readonly published: { channel: string; message: string }[] = [];
  readonly #listeners: ((channel: string, message: string) => void)[] = [];

  subscriber(): FormLayoutSubscriber & { deliver: boolean } {
    const listeners: ((channel: string, message: string) => void)[] = [];
    const client = {
      deliver: true,
      status: 'ready',
      subscribe: async () => {
        this.#listeners.push((channel, message) => {
          if (client.deliver) for (const listener of listeners) listener(channel, message);
        });
      },
      on: (_event: 'message', listener: (channel: string, message: string) => void) => {
        listeners.push(listener);
        return client;
      },
      once: () => client,
      removeListener: () => client,
    };
    return client;
  }

  async publish(channel: string, message: string): Promise<number> {
    this.published.push({ channel, message });
    for (const listener of this.#listeners) listener(channel, message);
    return this.#listeners.length;
  }
}

function world() {
  let clock = 1_000_000;
  const now = () => clock;
  const table: FormLayoutOverrideRow[] = [];
  const pubsub = new PubSub();
  const load = async () => table.map((row) => ({ ...row }));
  const events: string[] = [];

  function process(name: string) {
    const cache = new FormLayoutOverrideCache(load, { publisher: pubsub, now });
    const invalidate = cache.invalidateLocal.bind(cache);
    cache.invalidateLocal = () => {
      events.push(`${name}: cache dropped`);
      invalidate();
    };
    const forms = registry(() => cache);
    const bump = forms.bumpLayoutGeneration.bind(forms);
    forms.bumpLayoutGeneration = () => {
      events.push(`${name}: memo bumped`);
      bump();
    };
    const subscriber = pubsub.subscriber();
    return { cache, forms, subscriber };
  }

  /** A bus whose `set` lands one operator label on `note`, as the real Command commits it. */
  const commandBus = {
    run: async (command: Command<unknown>): Promise<unknown> => {
      const label = { en: `Label ${String(table.length + 1)}`, pl: `Etykieta ${String(table.length + 1)}` };
      table.splice(0, table.length, {
        id: 'row-1',
        formId: 'widget.edit',
        fieldKey: 'note',
        labels: label,
        helps: null,
        placeholders: null,
        section: null,
        before: null,
        after: null,
        hidden: false,
        readOnly: false,
        version: table.length + 1,
        updatedAt: new Date(clock),
      });
      events.push(`commit ${command.action}`);
      const result: FormLayoutWriteResult = { formId: 'widget.edit', operationId: 'op-1', rows: [...table] };
      return result;
    },
  } as unknown as CommandBus;

  return { now, advance: (ms: number) => void (clock += ms), table, pubsub, events, process, commandBus };
}

const labelOf = async (forms: SealedFormRegistry) =>
  (await forms.effectiveForms()).response.forms[0]!.fields.find((field) => field.key === 'note')!.label;

describe('the operator layer’s invalidation (T059, FR-097)', () => {
  it('drops this process’s cache, bumps its memo, then publishes { formId } — in that order, after the commit', async () => {
    const w = world();
    const a = w.process('a');
    const service = new FormLayoutService({ emFactory: () => ({}) as EntityManager, commandBus: w.commandBus, cache: a.cache, registry: () => a.forms });
    await service.set('widget.edit', [{ key: 'note', version: 0, labels: { en: 'x', pl: 'y' } }]);
    expect(w.events).toEqual(['commit custom_fields.form_layout.set', 'a: cache dropped', 'a: memo bumped', 'a: cache dropped']);
    expect(w.pubsub.published).toEqual([{ channel: FORM_LAYOUT_CHANGED_CHANNEL, message: JSON.stringify({ formId: 'widget.edit' }) }]);
  });

  it('changes a second process’s effective forms through the announcement', async () => {
    const w = world();
    const a = w.process('a');
    const b = w.process('b');
    // Process b's two listeners: its cache, and the platform's memo watcher.
    await b.cache.start(b.subscriber);
    b.subscriber.on('message', (channel) => {
      if (channel === FORM_LAYOUT_CHANGED_CHANNEL) b.forms.bumpLayoutGeneration();
    });
    expect(await labelOf(b.forms)).toBeUndefined();

    const service = new FormLayoutService({ emFactory: () => ({}) as EntityManager, commandBus: w.commandBus, cache: a.cache, registry: () => a.forms });
    await service.set('widget.edit', [{ key: 'note', version: 0, labels: { en: 'x', pl: 'y' } }]);

    expect(await labelOf(b.forms)).toEqual({ source: 'operator', text: { en: 'Label 1', pl: 'Etykieta 1' } });
    expect(await labelOf(a.forms)).toEqual({ source: 'operator', text: { en: 'Label 1', pl: 'Etykieta 1' } });
  });

  it('bounds a lost subscription by the TTL', async () => {
    const w = world();
    const a = w.process('a');
    const b = w.process('b');
    await b.cache.start(b.subscriber);
    b.subscriber.deliver = false;
    expect(await labelOf(b.forms)).toBeUndefined();

    const service = new FormLayoutService({ emFactory: () => ({}) as EntityManager, commandBus: w.commandBus, cache: a.cache, registry: () => a.forms });
    await service.set('widget.edit', [{ key: 'note', version: 0, labels: { en: 'x', pl: 'y' } }]);
    expect(await labelOf(b.forms)).toBeUndefined();

    w.advance(FORM_LAYOUT_CACHE_TTL_MS - 1);
    expect(await labelOf(b.forms)).toBeUndefined();
    w.advance(1);
    expect(await labelOf(b.forms)).toEqual({ source: 'operator', text: { en: 'Label 1', pl: 'Etykieta 1' } });
  });

  it('announces nothing for a write that changed nothing', async () => {
    const w = world();
    const a = w.process('a');
    const unchanged = { run: async () => ({ formId: 'widget.edit', operationId: null, rows: [] }) } as unknown as CommandBus;
    const service = new FormLayoutService({ emFactory: () => ({}) as EntityManager, commandBus: unchanged, cache: a.cache, registry: () => a.forms });
    await service.set('widget.edit', [{ key: 'note', version: 1 }]);
    expect(w.pubsub.published).toEqual([]);
  });
});

describe('the staleness bound is the cache’s TTL, once (SC-008)', () => {
  it('a memo computed just before the cache expires does not outlive it', async () => {
    const w = world();
    const a = w.process('a');
    const b = w.process('b');
    await b.cache.start(b.subscriber);
    b.subscriber.deliver = false;
    // t=0: process b fills its cache, and computes its memo over it.
    expect(await labelOf(b.forms)).toBeUndefined();
    // TTL−1: a row is written elsewhere, and b recomputes its memo (another form's announcement) over its still-valid cache.
    w.advance(FORM_LAYOUT_CACHE_TTL_MS - 1);
    const service = new FormLayoutService({ emFactory: () => ({}) as EntityManager, commandBus: w.commandBus, cache: a.cache, registry: () => a.forms });
    await service.set('widget.edit', [{ key: 'note', version: 0, labels: { en: 'x', pl: 'y' } }]);
    b.forms.bumpLayoutGeneration();
    expect(await labelOf(b.forms)).toBeUndefined();
    // TTL: the cache expires, and the memo must not stand a further TTL on top of it.
    w.advance(1);
    expect(await labelOf(b.forms)).toEqual({ source: 'operator', text: { en: 'Label 1', pl: 'Etykieta 1' } });
  });
});

describe('a failed publish (FR-097)', () => {
  it('still drops this process’s cache, and warns with the formId', async () => {
    const warnings: { object: Record<string, unknown>; message: string }[] = [];
    const rows: FormLayoutOverrideRow[] = [];
    let loads = 0;
    const cache = new FormLayoutOverrideCache(
      async () => {
        loads += 1;
        return [...rows];
      },
      {
        publisher: { publish: async () => Promise.reject(new Error('redis down')) },
        log: { warn: (object, message) => void warnings.push({ object, message }) },
      },
    );
    await cache.listAll();
    await cache.announce('widget.edit');
    await cache.listAll();
    expect(loads).toBe(2);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.object).toMatchObject({ formId: 'widget.edit' });
  });
});

describe('rekeyAtBoot (FR-099)', () => {
  it('rewrites each form on its own: one form failing does not stop the next', async () => {
    const warnings: Record<string, unknown>[] = [];
    const ran: string[] = [];
    const bus = {
      run: async (command: Command<unknown>) => {
        ran.push(command.objectId);
        if (command.objectId === 'widget.create') throw new Error('locked');
        return { formId: command.objectId, rekeyed: [{ formId: command.objectId, from: 'sku', to: 'code' }] };
      },
    } as unknown as CommandBus;
    const stub = {
      validateLayout: () => [],
      layoutForms: () => ({ forms: [] }),
      layoutForm: () => undefined,
      layoutRekeys: () => [
        { formId: 'widget.create', from: 'sku', to: 'code' },
        { formId: 'widget.edit', from: 'sku', to: 'code' },
      ],
      bumpLayoutGeneration: () => undefined,
    };
    const cache = new FormLayoutOverrideCache(async () => []);
    const em = { find: async () => [] } as unknown as EntityManager;
    const service = new FormLayoutService({ emFactory: () => em, commandBus: bus, cache, registry: () => stub, log: { warn: (object) => void warnings.push(object) } });
    expect(await service.rekeyAtBoot()).toBe(1);
    expect(ran).toEqual(['widget.create', 'widget.edit']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ formId: 'widget.create' });
  });
});

describe('detail passes the live family members to layoutForm (193 T065c, D-300.86)', () => {
  it('asks the registry for the live members of the form’s rows, and hands them to layoutForm', async () => {
    const stored = {
      id: 'row-1',
      formId: 'product.edit',
      fieldKey: 'attributeValues.color',
      labels: { en: 'Shade', pl: 'Odcień' },
      helps: null,
      placeholders: null,
      section: null,
      before: null,
      after: null,
      hidden: false,
      readOnly: false,
      version: 1,
      updatedAt: new Date('2026-12-02T00:00:00Z'),
    };
    const live = new Map([['attributeValues.*', new Set(['attributeValues.color'])]]);
    const calls: unknown[][] = [];
    const stub = {
      validateLayout: () => [],
      layoutForms: () => ({ forms: [] }),
      layoutForm: (...args: unknown[]) => {
        calls.push(['layoutForm', ...args]);
        return undefined;
      },
      layoutRekeys: () => [],
      bumpLayoutGeneration: () => undefined,
      liveFamilyMembers: async (...args: unknown[]) => {
        calls.push(['liveFamilyMembers', ...args]);
        return live;
      },
    };
    const em = { find: async () => [stored] } as unknown as EntityManager;
    const service = new FormLayoutService({ emFactory: () => em, commandBus: {} as CommandBus, cache: new FormLayoutOverrideCache(async () => []), registry: () => stub });
    await service.detail('product.edit');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(['liveFamilyMembers', 'product.edit', [expect.objectContaining({ fieldKey: 'attributeValues.color' })]]);
    expect(calls[1]![0]).toBe('layoutForm');
    expect(calls[1]![1]).toBe('product.edit');
    expect(calls[1]![3]).toBe(live);
  });
});
