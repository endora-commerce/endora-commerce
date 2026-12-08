import { describe, expect, it } from 'vitest';
import {
  CATALOG_WEBHOOK_EVENT_TYPES,
  CREDIT_LIMIT_WEBHOOK_EVENT_TYPES,
  CRM_WEBHOOK_EVENT_TYPES,
  ORGANIZATION_WEBHOOK_EVENT_TYPES,
  PROJECT_WEBHOOK_EVENT_TYPES,
  QUOTE_REQUEST_WEBHOOK_EVENT_TYPES,
  WEBHOOK_BUILT_IN_EVENT_TYPES,
  deliverableWebhookEventTypes,
  type WebhookEventRegistryPort,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { BRIDGED_EVENT_TYPES, registerModule } from './index.js';

/**
 * What the form offers. `WebhooksPage.tsx` renders one checkbox per element of
 * this function's answer over `GET /api/v1/admin/webhooks/event-types` and
 * keeps no list of its own — `admin/test/modules/webhooks/` holds that half.
 */
const offeredEventTypes = deliverableWebhookEventTypes;

/**
 * What the subscription form offers is what the bridge delivers.
 *
 * The form used to carry a list of its own — thirteen names, of which the
 * backend bridged two — so an operator could subscribe to an event that would
 * never arrive. Both sides now read one constant from the contracts package,
 * and this file is what holds them together: it composes the module against a
 * recording context and compares the event types it **subscribed its bridge
 * to** with the event types the form **offers** for the same contributions.
 * The same function also decides which names a write accepts
 * (`WebhookService`), so "offered", "accepted" and "bridged" are one set.
 */

interface Registration {
  build: (cradle: unknown) => unknown;
}

/** `ctx.asFunction(...).singleton().disposer(...)` — the registration is kept, the options are not. */
function registration(build: (cradle: unknown) => unknown): Registration & Record<string, unknown> {
  const self: Registration & Record<string, unknown> = { build };
  self['singleton'] = () => self;
  self['disposer'] = () => self;
  return self;
}

function compose(): { subscribed: string[]; registry: WebhookEventRegistryPort } {
  const subscribed: string[] = [];
  const registered = new Map<string, Registration>();
  const ctx = {
    asFunction: registration,
    di: {
      providePort: (name: string, value: Registration) => registered.set(name, value),
      register: (entries: Record<string, Registration>) => {
        for (const [name, value] of Object.entries(entries)) registered.set(name, value);
      },
    },
    subscribe: (eventType: string) => {
      subscribed.push(eventType);
    },
    routes: () => undefined,
    cradle: () => ({}),
    // `specs/192-organization-merge/` T055 — the merge participant's registration.
    merge: { host: () => undefined, participate: () => undefined },
  } as unknown as ModuleContext;

  registerModule(ctx);
  const registry = registered.get('webhookEventRegistry')?.build({}) as WebhookEventRegistryPort;
  return { subscribed, registry };
}

describe('webhooks — the bridged set equals the offered set', () => {
  it('bridges exactly the built-in event types when nothing is contributed, and the form offers exactly those', () => {
    const { subscribed } = compose();
    expect(subscribed).toEqual([...WEBHOOK_BUILT_IN_EVENT_TYPES]);
    expect(offeredEventTypes([])).toEqual(subscribed);
  });

  it('bridges from the contracts constant — the module keeps no list of its own', () => {
    expect(BRIDGED_EVENT_TYPES).toBe(WEBHOOK_BUILT_IN_EVENT_TYPES);
  });

  it('bridges a contributed type once, and the form offers it once — the two sets stay equal', () => {
    const { subscribed, registry } = compose();
    registry.register({ ownerModuleId: 'acme_loyalty', eventType: 'acme_loyalty.points_granted.v1' });
    registry.register({ ownerModuleId: 'acme_loyalty', eventType: 'acme_loyalty.points_granted.v1' });
    // A contributor naming a built-in type adds nothing to either side.
    registry.register({ ownerModuleId: 'orders', eventType: 'order.created.v1' });

    const contributed = ['acme_loyalty.points_granted.v1', 'order.created.v1'];
    expect(subscribed).toEqual([...WEBHOOK_BUILT_IN_EVENT_TYPES, 'acme_loyalty.points_granted.v1']);
    expect(offeredEventTypes(contributed)).toEqual(subscribed);
  });

  it('names no other module\'s event of its own accord — the six catalogue, quote and credit events arrive only by contribution', () => {
    const { subscribed } = compose();
    for (const eventType of [
      ...CATALOG_WEBHOOK_EVENT_TYPES,
      ...QUOTE_REQUEST_WEBHOOK_EVENT_TYPES,
      ...CREDIT_LIMIT_WEBHOOK_EVENT_TYPES,
      ...CRM_WEBHOOK_EVENT_TYPES,
      ...ORGANIZATION_WEBHOOK_EVENT_TYPES,
      ...PROJECT_WEBHOOK_EVENT_TYPES,
    ]) {
      expect(subscribed).not.toContain(eventType);
      expect(offeredEventTypes([])).not.toContain(eventType);
    }
  });

  it('with every contributing module present the bridged set and the offered set are the same fifteen names', () => {
    const { subscribed, registry } = compose();
    const contributions: Array<[string, readonly string[]]> = [
      ['crm', CRM_WEBHOOK_EVENT_TYPES],
      ['catalog', CATALOG_WEBHOOK_EVENT_TYPES],
      ['quote_requests', QUOTE_REQUEST_WEBHOOK_EVENT_TYPES],
      ['credit_limits', CREDIT_LIMIT_WEBHOOK_EVENT_TYPES],
      // `specs/192-organization-merge/` FR-054 — the first Organization event.
      ['organizations', ORGANIZATION_WEBHOOK_EVENT_TYPES],
      // US6 — the first Project event.
      ['projects', PROJECT_WEBHOOK_EVENT_TYPES],
    ];
    for (const [ownerModuleId, eventTypes] of contributions) {
      for (const eventType of eventTypes) registry.register({ ownerModuleId, eventType });
    }

    // What `GET /api/v1/admin/webhooks/event-types` answers with every owner
    // present. Not `registry.list()`: that asks the lifecycle registry who is
    // present, which only a composed application has loaded.
    const contributed = contributions.flatMap(([, eventTypes]) => [...eventTypes]);
    expect(offeredEventTypes(contributed)).toEqual(subscribed);
    expect(subscribed).toEqual([
      'order.created.v1',
      'order.status_changed.v1',
      'crm.opportunity.status_changed.v1',
      'crm.opportunity.created.v1',
      'crm.opportunity.closed.v1',
      // `specs/203-quote-led-crm/` (AQ-1 = A) — the v2 successors, beside v1.
      'crm.opportunity.status_changed.v2',
      'crm.opportunity.closed.v2',
      'product.created.v1',
      'product.updated.v1',
      'product.archived.v1',
      'rfq.created.v1',
      'rfq.expired.v1',
      'credit_limit.adjusted.v1',
      'organization.merged.v1',
      'project.merged.v1',
    ]);
    expect(new Set(subscribed).size).toBe(subscribed.length);
  });

  it('offers nothing the bridge was never subscribed to — four names nothing emits, and one emitted in-process only', () => {
    const { subscribed } = compose();
    for (const eventType of [
      'rfq.quoted.v1',
      'rfq.accepted.v1',
      'payment.settled.v1',
      'credit_limit.reservation_released.v1',
      // Emitted since issue #242, on the in-process bus only: a webhook
      // receiver is told about a cancellation by `order.status_changed.v1`
      // (`to: 'cancelled'`), and is not offered a second name for it.
      'order.cancelled.v1',
    ]) {
      expect(subscribed).not.toContain(eventType);
      expect(offeredEventTypes([])).not.toContain(eventType);
    }
  });
});
