import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  adminOrderStatusListResponseSchema,
  type AdminOrderStatusListResponse,
  type OrderStatusDefinitionRecord,
  type SalesChannelOption,
  deliveryMethodUpsertSchema,
  type DeliveryMethodAdapterOption,
  type DeliveryMethodAdminListItem,
  type DeliveryMethodAvailability,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  makeDeactivateCreatedDeliveryMethodCommand,
  makeDeleteDeliveryMethodCommand,
  makeWithdrawCreatedDeliveryMethodCommand,
  makeUpsertDeliveryMethodCommand,
  type ShipmentUsageCounter,
} from './commands/delivery-method.commands.js';
import { DeliveryMethod } from './entities/delivery-method.entity.js';
import {
  effectiveState,
  toModulePresenceDto,
  type SalesChannelMembershipPort,
} from '@endora-commerce/platform/kernel';
import type { ShippingAdapterRegistry } from './services/shipping-adapter-registry.js';
import type { ShippingMethodEligibilityService } from './services/shipping-method-eligibility.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { getResolvedChannel, SalesChannel } from '@endora-commerce/platform/kernel';
import {
  deliveryMethodIdsAvailableInChannel,
  type DeliveryMethodChannelReads,
} from './services/channel-availability.js';

/**
 * Delivery-method catalog routes (feature 035 — adapter framework).
 *
 * Public read endpoint lists active, eligible methods for storefront checkout;
 * admin mutation lives under `/api/v1/admin/delivery-methods`. Eligibility
 * validators (validateUseOnStorefront) + registered-adapter filtering are
 * layered on by the eligibility service; the org allow-list filter is retained.
 */
export interface DeliveryMethodsPublicDeps {
  emFactory: () => EntityManager;
  /**
   * The bridge reads behind the catalogue's sales-channel filter. Required, not
   * optional: an absent one would be indistinguishable from "no method is
   * restricted", which offers every method on every channel.
   */
  salesChannelMembership: DeliveryMethodChannelReads;
  /**
   * Feature 026 US4 — per-Organization allow-list of delivery-method IDs.
   * Empty / null ⇒ platform defaults apply (every active method is offered).
   */
  resolveOrganizationDeliveryMethodAllowList?: (req: FastifyRequest) => Promise<string[] | null>;
  /** Feature 035 — resolves a method's storefront renderer key. */
  registry?: ShippingAdapterRegistry;
  /** Feature 035 — applies adapter `validateUseOnStorefront` + registered-adapter filtering. */
  eligibility?: ShippingMethodEligibilityService;
}

export interface DeliveryMethodsAdminDeps {
  emFactory: () => EntityManager;
  requireAdmin: RequireAdminFactory;
  /** Issue #125 — the two admin writes run on the bus (Principle XIII). */
  commandBus: CommandBus;
  /** Feature 005 / T027b — new delivery methods auto-bind to the system default. */
  salesChannelMembership?: SalesChannelMembershipPort;
  /**
   * Who is acting, for the audit row of every channel assignment this route
   * changes. A change of where a method is offered is a Principle XIII write
   * like the method's own, and an audit row without its actor answers "what
   * changed" and not "who changed it".
   */
  resolveAuditActor?: (request: FastifyRequest) => { actorAdminUserId: string | null };
  /** Feature 035 — validates `adapter` against the registered adapters. */
  registry?: ShippingAdapterRegistry;
  /**
   * Issue #3976 — the shop's configured order statuses, as `orders` answers
   * them; `null` while it cannot. Powers
   * `/admin/delivery-methods/order-statuses` and checks the `statusOn…` a save
   * names. Required: a method saved unchecked is how a status nobody has came
   * to be stored.
   */
  orderStatuses: () => Promise<OrderStatusDefinitionRecord[] | null>;
  /**
   * Feature 075 — the FR-003 delete guard's count, asked of `shipments` because
   * the rows are its own. Required, not optional: a guard that can be left out
   * is a guard that silently is, and it is the only thing protecting shipment
   * history from a delete (there is no foreign key). The upsert asks it too,
   * before it rebinds a method to another adapter.
   */
  countShipmentsForMethod: ShipmentUsageCounter;
}

function rendererKeyFor(deps: { registry?: ShippingAdapterRegistry }, adapter: string): string | null {
  return deps.registry?.get(adapter)?.renderers?.storefront ?? null;
}

export async function registerDeliveryMethodsPublicRoutes(
  app: FastifyInstance,
  deps: DeliveryMethodsPublicDeps,
): Promise<void> {
  app.get('/api/v1/delivery-methods', async (request) => {
    const em = deps.emFactory();
    let rows = await em.find(DeliveryMethod, { status: 'active' }, { orderBy: { code: 'asc' } });

    // Feature 026 US4 — intersect with the Organization's delivery-method
    // allow-list when one is configured.
    if (deps.resolveOrganizationDeliveryMethodAllowList) {
      const allowList = await deps.resolveOrganizationDeliveryMethodAllowList(request);
      if (allowList && allowList.length > 0) {
        const allowSet = new Set(allowList);
        rows = rows.filter((m) => allowSet.has(m.id));
      }
    }

    // The sales-channel filter (Constitution XII): only the methods offered in
    // the channel **this request resolved**. A method bound to no channel is
    // offered in every one — `services/channel-availability.ts` states the rule
    // and why it differs from a product's.
    //
    // `getResolvedChannel` and not the nullable `currentSalesChannel()`: inside
    // `/api/v1/*` the resolver always leaves a channel (it falls back to the
    // system default), so "no channel" here can only be a composition that
    // mounted this route without the resolver — and that must stop the request
    // rather than list every method on it.
    const channel = getResolvedChannel(request);
    rows = rows.filter((method) => method.currency === channel.defaultCurrency);
    const offered = await deliveryMethodIdsAvailableInChannel(
      deps.salesChannelMembership,
      channel.id,
      rows.map((m) => m.id),
    );
    rows = rows.filter((m) => offered.has(m.id));

    // Feature 035 — adapter validateUseOnStorefront + registered-adapter filter.
    // The adapter context is deliberately left as it was (`salesChannelId:
    // null`): which channel an adapter's own validator is told about is a
    // separate question from which methods the channel offers, and changing it
    // here would change what every gateway and carrier module decides.
    if (deps.eligibility) {
      rows = await deps.eligibility.filter(rows, {
        salesChannelId: null,
        organizationId: null,
        customerAccountId: null,
        surface: 'storefront',
      });
    }

    return { data: rows.map((m) => serializeDeliveryMethod(m, deps)) };
  });
}

export async function registerDeliveryMethodsAdminRoutes(
  app: FastifyInstance,
  deps: DeliveryMethodsAdminDeps,
): Promise<void> {
  const requireAdmin = deps.requireAdmin;

  app.get(
    '/api/v1/admin/delivery-methods',
    { preHandler: requireAdmin('delivery_methods:read') },
    async () => {
      const em = deps.emFactory();
      const rows = await em.find(DeliveryMethod, {}, { orderBy: { code: 'asc' } });
      const data = await Promise.all(rows.map((m) => serializeAdmin(m, deps)));
      return { data };
    },
  );

  /**
   * The adapters an operator may bind a method to — powers the adapter picker
   * on `/delivery-methods`.
   *
   * `list()` and not `listAll()`: the picker offers what can ship a parcel now,
   * so a carrier module an operator switched off drops out of the choice while
   * the rows already bound to it keep saying why they are unavailable (the
   * `availability` projection below). Registered before the `:code` write so
   * the literal segment is never read as a method code.
   */
  app.get(
    '/api/v1/admin/delivery-methods/adapters',
    { preHandler: requireAdmin('delivery_methods:read') },
    async () => {
      const registry = deps.registry;
      const data: DeliveryMethodAdapterOption[] = (registry?.list() ?? []).map((key) => ({
        key,
        ownerModule: registry?.ownerOf(key) ?? '',
      }));
      return { data };
    },
  );

  /**
   * The order statuses the form's `statusOn…` pickers offer (review of issue
   * #3976): the shop's own, as `orders` configures them, with every name the
   * operator gave, in lifecycle order — the same answer as `payment_methods`'
   * `GET /api/v1/admin/order-statuses`.
   *
   * **This module's own route, on its own read code.** The form used to read
   * `payment_methods`' list, so switching `payment_methods` off — which an
   * operator may do independently — left this form with no statuses at all.
   * `orders` cannot serve it in this module's place: it is non-deactivatable,
   * and a locked module gating a route on two switchable modules' codes is the
   * stranded screen D-173's foreign-gate sweep refuses (`locked-consumer`).
   *
   * 503 `ORDER_STATUSES_UNAVAILABLE` while `orders` cannot answer, so the form
   * disables its pickers rather than offering a list it made up. Registered
   * before the `:code` write, like the adapters above.
   */
  app.get(
    '/api/v1/admin/delivery-methods/order-statuses',
    {
      preHandler: requireAdmin('delivery_methods:read'),
      schema: { response: { 200: adminOrderStatusListResponseSchema } },
    },
    async (): Promise<AdminOrderStatusListResponse> => {
      const statuses = await deps.orderStatuses();
      if (statuses === null) {
        throw new HttpError(
          503,
          ERROR_CODES.ORDER_STATUSES_UNAVAILABLE,
          'The order statuses cannot be read right now. Try again later.',
        );
      }
      return {
        data: statuses.map(({ code, name, defaultName, isTerminal }) => ({ code, name, defaultName, isTerminal })),
      };
    },
  );

  /**
   * The sales channels a method may be assigned to — the options of the form's
   * **Sales channels** field.
   *
   * Gated on this module's own read code, and deliberately not on the
   * sales-channel module's. Choosing where a method is offered is part of
   * configuring the method (the `PUT` below takes `salesChannelIds` on this
   * module's write code alone, by owner ruling), so the administrator who may
   * do that must be able to see what there is to choose from; sending them to
   * `GET /api/v1/admin/sales-channels` would hand the field a 403 for every
   * role that configures methods and does not administer channels. It answers
   * the four fields a choice needs and nothing of a channel's configuration.
   *
   * Inactive channels are included and flagged: a method may be assigned to
   * one, and a form that could not show it would drop it on the next save.
   */
  app.get(
    '/api/v1/admin/delivery-methods/sales-channels',
    { preHandler: requireAdmin('delivery_methods:read') },
    async () => {
      const channels = await deps
        .emFactory()
        .find(SalesChannel, {}, { orderBy: { code: 'asc' } });
      const data: SalesChannelOption[] = channels.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        active: c.active,
      }));
      return { data };
    },
  );

  app.put<{ Params: { code: string } }>(
    '/api/v1/admin/delivery-methods/:code',
    {
      preHandler: requireAdmin('delivery_methods:write'),
      schema: { body: deliveryMethodUpsertSchema },
    },
    async (request) => {
      const body = deliveryMethodUpsertSchema.parse(request.body);
      const em = deps.emFactory();

      // The read tells the Command whether this call creates or updates, and
      // tells the adapter guard below what the row is bound to now; the write
      // itself happens inside the bus transaction, which is also where the
      // adapter is resolved against the row it finds (#125).
      const existing = await em.findOne(DeliveryMethod, { code: request.params.code });

      // Only hard-reject an explicitly provided unknown adapter the row does
      // not already carry. A row whose adapter is not registered is retained
      // but excluded from selection by the eligibility filter (FR-003), so an
      // admin can still manage — re-price, deactivate — a row whose carrier
      // module is gone, and a form that sends the adapter it was shown does not
      // turn that edit into a 400. Choosing an unknown key is what is refused.
      if (
        body.adapter !== undefined &&
        body.adapter !== existing?.adapter &&
        deps.registry &&
        !deps.registry.isRegistered(body.adapter)
      ) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          `Unknown shipping adapter "${body.adapter}". Register an adapter module first.`,
        );
      }
      // The order statuses the method may name (FR-008, issue #3976), read
      // before the Command and checked inside it against the row it sees.
      const statuses = await deps.orderStatuses();
      const orderStatuses = statuses === null ? null : new Map(statuses.map((s) => [s.code, { isTerminal: s.isTerminal }]));

      // Before anything is written: every channel named must exist. An unknown
      // id used to surface as a foreign-key failure from the membership write —
      // a 500, **after** the Command had committed the row — which for a new
      // method left it with no membership at all, and no membership means
      // offered on every channel.
      await assertSalesChannelsExist(em, body.salesChannelIds);

      const { method: row, created: isNew } = await deps.commandBus.run(
        makeUpsertDeliveryMethodCommand(
          {
            code: request.params.code,
            body,
            existingId: existing?.id ?? null,
            orderStatuses,
          },
          deps.countShipmentsForMethod,
        ),
      );

      // Channel membership is the sales-channel bridge's own write, on its own
      // EntityManager, so it stays outside the Command rather than pretending to
      // share its transaction.
      if (deps.salesChannelMembership) {
        try {
          await applyChannelSelection(
            deps.salesChannelMembership,
            row.id,
            body.salesChannelIds,
            isNew,
            deps.resolveAuditActor?.(request) ?? { actorAdminUserId: null },
          );
        } catch (error) {
          // Fail closed. The row and its memberships are written on two
          // transactions, and a **new** row whose assignment failed is a
          // method bound to nothing — offered on every channel, which is wider
          // than anything the operator asked for. So the creation is taken
          // back, and the caller is told it failed. An update needs nothing
          // here: its assignment is replaced in one transaction of the bridge's
          // own, so a failure leaves the method offered exactly where it was.
          //
          // The take-back does not go through the operator's delete and its
          // `shipments` usage guard — a row created in this request cannot be
          // referenced, and the guard refuses whenever `shipments` is off —
          // and if the removal itself fails the row is left **inactive**, so
          // the worst outcome is a method that is not offered.
          if (isNew) {
            await withdrawCreatedMethod(deps, row.id, request);
          }
          throw error;
        }
      }

      return { data: await serializeAdmin(row, deps) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/delivery-methods/:id',
    { preHandler: requireAdmin('delivery_methods:write') },
    async (request, reply) => {
      // The 404 and the delete-guard (FR-003) live inside the Command, so a
      // method that is gone is answered before another module is asked about
      // it. The count itself comes from `shipments` — see the Command's
      // `ShipmentUsageCounter` for why it no longer runs on this transaction.
      await deps.commandBus.run(
        makeDeleteDeliveryMethodCommand(request.params.id, deps.countShipmentsForMethod),
      );
      return reply.status(204).send();
    },
  );
}

/**
 * Removes a method this request created, or — failing that — leaves it inactive.
 * Never throws: the caller is already reporting the failure that made this
 * necessary, and that is the one the client must see.
 */
async function withdrawCreatedMethod(
  deps: DeliveryMethodsAdminDeps,
  methodId: string,
  request: FastifyRequest,
): Promise<void> {
  try {
    await deps.commandBus.run(makeWithdrawCreatedDeliveryMethodCommand(methodId));
    return;
  } catch (removeError) {
    request.log.error(
      { err: removeError, deliveryMethodId: methodId },
      '[delivery_methods] a new method whose channel assignment failed could not be removed; ' +
        'setting it inactive instead',
    );
  }
  try {
    await deps.commandBus.run(makeDeactivateCreatedDeliveryMethodCommand(methodId));
  } catch (deactivateError) {
    request.log.error(
      { err: deactivateError, deliveryMethodId: methodId },
      '[delivery_methods] a new method whose channel assignment failed could be neither removed nor ' +
        'set inactive; it is active with no channel assignment — offered on every sales ' +
        'channel — until an operator assigns, deactivates or deletes it',
    );
  }
}

/**
 * What `salesChannelIds` on the upsert body means — three answers, and the
 * difference between the first two is the point.
 *
 * - **Omitted** — the caller said nothing about channels. An update leaves the
 *   memberships exactly as they are. A create binds the new method to the
 *   system-default channel, which is what this route has always done for a
 *   caller that does not send the field: an integration written before channels
 *   could be chosen keeps producing the row state it always produced, and a new
 *   method does not appear on a second channel because nobody mentioned it.
 * - **`[]`** — the caller chose "no restriction". Every membership is removed
 *   and the method is offered in every channel. This is what the admin form
 *   sends for "All channels", on create as on edit, and it is why an empty set
 *   is not treated as an omission any more.
 * - **One or more ids** — exactly those channels, replacing whatever was there.
 */
async function applyChannelSelection(
  membership: SalesChannelMembershipPort,
  methodId: string,
  salesChannelIds: string[] | undefined,
  created: boolean,
  actor: { actorAdminUserId: string | null },
): Promise<void> {
  if (salesChannelIds === undefined) {
    if (created) await membership.bindToDefaultIfEmpty('delivery-method', methodId, actor);
    return;
  }
  if (salesChannelIds.length === 0) {
    await membership.clearChannelsForEntity('delivery-method', methodId, actor);
    return;
  }
  // One transaction of the bridge's own: the set is replaced whole or not at
  // all, so a failure cannot leave the method on a mixture of the old channels
  // and the new ones.
  const [first, ...rest] = salesChannelIds as [string, ...string[]];
  await membership.replaceChannelsForEntity('delivery-method', methodId, [first, ...rest], actor);
}

/**
 * Refuses a `salesChannelIds` naming a channel that does not exist — one deleted
 * while the form was open, or a mistyped id from an API caller — with a field
 * error, before the method is written.
 *
 * `SalesChannel` is the platform's published entity for a kernel-owned table,
 * read here as the channel-options route above reads it; an inactive channel is
 * a channel, and a method may be assigned to one.
 */
async function assertSalesChannelsExist(
  em: EntityManager,
  salesChannelIds: readonly string[] | undefined,
): Promise<void> {
  if (salesChannelIds === undefined || salesChannelIds.length === 0) return;
  const ids = [...new Set(salesChannelIds)];
  const known = new Set(
    (await em.find(SalesChannel, { id: { $in: ids } }, { fields: ['id'] })).map((c) => c.id),
  );
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length === 0) return;
  throw new HttpError(
    400,
    ERROR_CODES.VALIDATION_FAILED,
    'One or more of the sales channels do not exist. Reload and choose again.',
    unknown.map((id) => ({ path: 'salesChannelIds', issue: id })),
  );
}

function serializeDeliveryMethod(m: DeliveryMethod, deps: { registry?: ShippingAdapterRegistry }) {
  return {
    id: m.id,
    code: m.code,
    name: m.name,
    adapter: m.adapter,
    cost: { amount: Number(m.cost), currency: m.currency },
    status: m.status,
    rendererKey: rendererKeyFor(deps, m.adapter),
  };
}

/**
 * Why this method is — or is not — offered at checkout, read off the registry
 * the public list filters on. Presence-blind for the owner and presence-aware
 * for the verdict, like the payment twin: an admin has to see the row *and*
 * which module would bring it back.
 */
function availabilityOf(
  m: DeliveryMethod,
  deps: { registry?: ShippingAdapterRegistry },
): DeliveryMethodAvailability {
  const ownerModule = deps.registry?.ownerOf(m.adapter) ?? null;
  const presence = ownerModule === null ? undefined : effectiveState.presence(ownerModule);
  return {
    ownerModule,
    available: deps.registry?.isAvailable(m.adapter) ?? false,
    ownerPresence: presence ? toModulePresenceDto(presence) : null,
  };
}

async function serializeAdmin(
  m: DeliveryMethod,
  deps: DeliveryMethodsAdminDeps,
): Promise<DeliveryMethodAdminListItem> {
  const channels = deps.salesChannelMembership
    ? await deps.salesChannelMembership.listChannelsForEntity('delivery-method', m.id)
    : [];
  return {
    id: m.id,
    code: m.code,
    adapter: m.adapter,
    name: m.name,
    cost: { amount: Number(m.cost), currency: m.currency },
    status: m.status,
    statusOnSuccess: m.statusOnSuccess,
    statusOnFailure: m.statusOnFailure,
    salesChannelIds: channels.map((c) => c.id),
    rendererKey: deps.registry?.get(m.adapter)?.renderers?.admin ?? null,
    availability: availabilityOf(m, deps),
  };
}
