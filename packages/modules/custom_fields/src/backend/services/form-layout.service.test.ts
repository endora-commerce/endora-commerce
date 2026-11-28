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

function registry(layer: () => FormLayoutOverrideCache, now: () => number): SealedFormRegistry {
  return sealedFormRegistry({
    fieldSets: [{ moduleId: 'widgets', set: SET }],
    adminForms: [{ moduleId: 'widgets', form: EDIT }],
    origins: { widgets: 'core', custom_fields: 'core' },
    operatorLayer: layer,
    now,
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
    const cache = new FormLayoutOverrideCache(load, pubsub, now);
    const invalidate = cache.invalidateLocal.bind(cache);
    cache.invalidateLocal = () => {
      events.push(`${name}: cache dropped`);
      invalidate();
    };
    const forms = registry(() => cache, now);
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
      const result: FormLayoutWriteResult = { formId: 'widget.edit', rows: [...table], revert: [{ recordId: 'note', before: { content: null }, after: { version: 1 } }] };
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
    const unchanged = { run: async () => ({ formId: 'widget.edit', rows: [], revert: [] }) } as unknown as CommandBus;
    const service = new FormLayoutService({ emFactory: () => ({}) as EntityManager, commandBus: unchanged, cache: a.cache, registry: () => a.forms });
    await service.set('widget.edit', [{ key: 'note', version: 1 }]);
    expect(w.pubsub.published).toEqual([]);
  });
});
