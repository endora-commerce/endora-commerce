import type { FastifyRequest } from 'fastify';
import type { Queue, Worker } from 'bullmq';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  WEBHOOK_BUILT_IN_EVENT_TYPES,
  deliverableWebhookEventTypes,
  type WebhookEventRegistryPort,
} from '@endora-commerce/contracts';
import { z } from 'zod';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { effectiveState, lazyPort, type ModuleContext } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { registerWebhooksAdminRoutes } from './routes.js';
import { bridgeEventHandler } from './services/event-bridge.js';
import { WebhookEventRegistry } from './services/webhook-event-registry.js';
import { WebhookService } from './services/webhook-service.js';
import {
  createWebhookQueue,
  createWebhookWorker,
  type WebhookJobData,
} from './services/webhook-queue.js';
import { createDeliveryProcessor } from './services/webhook-delivery-worker.js';
import {
  WEBHOOK_DELIVERY_RETENTION_DEFAULT_DAYS,
  WEBHOOK_DELIVERY_RETENTION_SETTING,
  WebhookDeliveryRetentionService,
  retentionDaysFrom,
} from './services/delivery-retention.js';
import { startWebhookDeliveryRetention } from './services/delivery-retention-worker.js';
import { WebhookDelivery } from './entities/webhook-delivery.entity.js';
import { Webhook } from './entities/webhook.entity.js';
import { WebhookOrganizationMergeParticipant, type WebhookMergeParticipantDeps } from './merge/organization-merge-participant.js';

/**
 * `webhooks` — the module whose subscriptions are rows, not registrations
 * (feature 072, wave 1, T098).
 *
 * `api_keys/plugin.ts` built the `WebhookService` and mounted the admin routes;
 * `composition.ts` created the queue, wired the EventBus bridge and started the
 * delivery worker. Three files for one module, none of them its own.
 *
 * **The gating question this module poses is the interesting part.** A webhook
 * subscription is a database row an operator creates at runtime, so there is no
 * registration seam per subscription to wrap — the obvious reading of
 * Constitution XVII ("gate every subscription") has nothing to attach to. But
 * the module owns exactly **two** EventBus subscriptions, one per bridged event
 * type, and every delivery in the platform passes through them. Gating the
 * bridge stops all of it at one seam, and does so without consulting the
 * database: while the module is off, the subscription lookup is never reached,
 * so no row is read and no job is enqueued.
 *
 * That also gives the right off-state semantics. Switching `webhooks` off is
 * not uninstalling: the subscriptions stay in the table, deliveries already
 * recorded stay in `webhook_deliveries`, and switching it back on resumes
 * bridging without the operator re-creating anything. Events emitted while it
 * was off are simply not delivered, which is what "behaves as if never
 * installed" means for a module whose job is to react to events.
 *
 * **The delivery consumer came home in T143a cluster 6.** T098 left it in
 * `composition.ts` on the grounds that "whether workers run at all is a
 * deployment decision" — true of the *flag*, and not of the worker. Built by a
 * root it was the one part of this module no lifecycle seam covered: the
 * bridge stopped enqueuing when the module went off, while the consumer kept
 * draining whatever was already on the queue and kept writing
 * `webhook_deliveries` rows. `ctx.worker` puts it behind `defineModuleWorker`,
 * which pauses it with the module and resumes it with it. The deployment half
 * stays a root's, as `webhooksRunWorkers` — the same shape `searchRunWorkers`
 * already has, and for the same reason: the harness runs no consumer, and
 * deriving that from `BACKEND_ROLE` here would start one in every test file.
 */

/**
 * The events bridged to the delivery queue (contracts/order-webhooks.md §2).
 *
 * **Not a list of this module's own**: it is the contracts package's constant,
 * which the subscription form offers from as well, so what is offered and what
 * is bridged are one array (issue #173). Adding an event type means adding it
 * there; `bridged-equals-offered.test.ts` holds the two sides together.
 */
export const BRIDGED_EVENT_TYPES = WEBHOOK_BUILT_IN_EVENT_TYPES;

export interface WebhooksCradle {
  readonly emFactory: () => EntityManager;
  /**
   * Runs the subscription writes as Commands (issue #2474), which record each
   * write's audit entry and name the acting admin themselves.
   */
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly redis: import('ioredis').Redis;
  /**
   * Whether this composition runs the delivery consumer (Principle X).
   * Root-supplied: production follows `BACKEND_ROLE`, the harness runs none.
   */
  readonly webhooksRunWorkers: boolean;
  readonly webhookService: WebhookService;
  readonly webhookQueue: Queue<WebhookJobData>;
  readonly webhookDeliveryWorker: Worker<WebhookJobData>;
  /** The platform's settings read: the delivery-history retention window (issue #928). */
  readonly settingsReadPort: SettingsReadPort;
  /** Deletes finished delivery rows past `webhooks.delivery_retention_days` (issue #928). */
  readonly webhookDeliveryRetention: WebhookDeliveryRetentionService;
  /** The event types other modules offer — a contribution seam, registered ungated. */
  readonly webhookEventRegistry: WebhookEventRegistryPort;
  /**
   * Who the acting admin is, from the production actor (feature 080, T051).
   * Root-supplied, like the other request resolvers; both roots answer it from
   * `request.actor` and throw 401 for a non-admin.
   */
  readonly adminContextResolver: (req: FastifyRequest) => { adminUserId: string };
}

export function registerModule(ctx: ModuleContext): void {
  // `specs/192-organization-merge/` T055 — this module's part of an
  // Organization merge, under the key its manifest declares.
  const mergeDeps = (): WebhookMergeParticipantDeps => ctx.cradle<WebhookMergeParticipantDeps>();
  ctx.merge.participate(
    'organization',
    'bound-webhooks',
    new WebhookOrganizationMergeParticipant({
      emFactory: () => mergeDeps().emFactory(),
      commandBus: { run: (command) => mergeDeps().commandBus.run(command) },
    }),
  );

  /**
   * Issue #928 — the retention window of the delivery history. The setting
   * is platform-wide, so it is read with `null` for the channel; a read that
   * fails, or a value outside 1–3650 whole days, is the default. Read per
   * call, so an operator's change applies to the next tick and, since #1003,
   * to the next enqueued job.
   */
  const readRetentionDays = async (): Promise<number> => {
    try {
      return retentionDaysFrom(
        await ctx
          .cradle<WebhooksCradle>()
          .settingsReadPort.get(WEBHOOK_DELIVERY_RETENTION_SETTING, null, z.unknown()),
      );
    } catch {
      return WEBHOOK_DELIVERY_RETENTION_DEFAULT_DAYS;
    }
  };

  ctx.di.providePort(
    'webhookService',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: WebhooksCradle) =>
          new WebhookService(emFactory, commandBus, () =>
            // Read per write rather than captured: the registry answers for the
            // contributors that are present *now*, and it is registered ungated
            // further down, so resolving it here cannot meet a gate.
            deliverableWebhookEventTypes(
              ctx.cradle<WebhooksCradle>().webhookEventRegistry.list().map((descriptor) => descriptor.eventType),
            ),
          ),
      )
      .singleton(),
  );

  ctx.di.register({
    webhookQueue: ctx
      .asFunction(({ redis }: WebhooksCradle) => createWebhookQueue(redis))
      .singleton()
      .disposer((queue: Queue<WebhookJobData>) => queue.close().catch(() => undefined)),

    /**
     * The delivery consumer: HMAC signing, retries and the
     * `webhook_deliveries` bookkeeping (T143a).
     *
     * The drain is not this registration's job: `ctx.worker` puts the worker
     * on the composition's list, and the composition closes it on
     * `app.close()` and again at the start of `dispose()`, while the container
     * still resolves — an in-flight job's `recordDelivery` goes through this
     * module's gated port, which no longer resolves once the container is
     * disposing (issue #2408). The **disposer** stays as a backstop, so a
     * composition that disposes its container without either still closes the
     * worker before the Redis sockets go; `close()` on a closed worker is a
     * no-op. Nothing resolves it unless `webhooksRunWorkers` is true, and a
     * registration nobody resolves is never constructed, so a composition that
     * runs no consumer pays nothing for this.
     */
    webhookDeliveryWorker: ctx
      .asFunction(({ redis }: WebhooksCradle) =>
        createWebhookWorker(
          redis,
          createDeliveryProcessor({
            // Read per call rather than captured: `webhookService` is this
            // module's own gated port, and a job draining mid-flight must
            // still meet the gate.
            recordDelivery: async (input) => {
              await ctx.cradle<WebhooksCradle>().webhookService.recordDelivery(input);
            },
          }),
        ),
      )
      .singleton()
      .disposer((worker: Worker<WebhookJobData>) => worker.close().catch(() => undefined)),

    /**
     * Issue #928 — the retention window of the delivery history, and since
     * #1003 of the finished `webhook.deliver` jobs in Redis as well.
     */
    webhookDeliveryRetention: ctx
      .asFunction(
        ({ emFactory }: WebhooksCradle) =>
          new WebhookDeliveryRetentionService(
            emFactory,
            readRetentionDays,
            () => ctx.cradle<WebhooksCradle>().webhookQueue,
          ),
      )
      .singleton(),
  });

  /**
   * One `ctx.subscribe` per bridged type. The kernel's wrapper is what makes
   * the module's effective state decide whether the handler runs at all, so
   * the lookup inside is never reached while the module is off.
   */
  /**
   * The registry of contributed types, once something has resolved it. Held
   * here because the bridge asks it a question the port does not carry —
   * whether a contributed type's owner is present at delivery time.
   */
  let contributedTypes: WebhookEventRegistry | undefined;

  const bridge = (eventType: string): void => {
    ctx.subscribe(eventType, (payload) => {
      // A contributed type is delivered only while its owner is present. An
      // in-memory answer, asked before the subscription lookup, so an event of
      // a switched-off module reads no row and enqueues nothing.
      if (contributedTypes !== undefined && !contributedTypes.isDeliverable(eventType)) return;
      const { webhookQueue, webhookService } = ctx.cradle<WebhooksCradle>();
      return bridgeEventHandler(eventType, {
        queue: webhookQueue,
        subscriptionLookup: webhookService,
        // Issue #1003 — every job carries the window as an age bound.
        retentionDays: readRetentionDays,
      })(payload);
    });
  };

  for (const eventType of BRIDGED_EVENT_TYPES) bridge(eventType);

  /**
   * The event types other modules offer (`specs/143-crm-sales-opportunities/`,
   * research R-27) — a **contribution seam**, so a plain `ctx.di.register` and
   * not a `providePort`: a contributor pushes from a boot hook, and a boot hook
   * that resolved a gated port would stop the backend from starting whenever
   * this module was switched off.
   *
   * A pushed type is bridged with the same `ctx.subscribe` as the two above,
   * issued when the push arrives — during the boot phase, after registration
   * has ended. That is accepted: `ctx.subscribe` attaches the handler to the
   * bus at once, wrapped in this module's effective state, and has no
   * registration window. So the gate is still one seam, and it is this
   * module's.
   *
   * `list()` leaves out a type whose owner is not effectively present; the
   * answer is asked per read, so an operator's flip takes effect without a
   * restart.
   */
  ctx.di.register({
    webhookEventRegistry: ctx
      .asFunction(
        (): WebhookEventRegistryPort => {
          contributedTypes = new WebhookEventRegistry({
            isPresent: (moduleId) => effectiveState.isPresent(moduleId),
            bridge,
            alreadyBridged: BRIDGED_EVENT_TYPES,
          });
          return contributedTypes;
        },
      )
      .singleton(),
  });

  ctx.routes(async (app) => {
    const { requireAdmin, webhooksRunWorkers } = ctx.cradle<WebhooksCradle>();

    // `ctx.worker` wraps it in `defineModuleWorker`, so it starts paused when
    // the module is off and the orchestrator pauses and resumes it as the
    // operator flips the module. Attached here rather than at registration
    // because that is where `app.log` exists — the same place
    // `google_analytics` attaches its delivery consumer.
    if (webhooksRunWorkers) {
      ctx.worker(ctx.cradle<WebhooksCradle>().webhookDeliveryWorker, { logger: app.log });
    }

    // Issue #928 — the daily retention tick of the delivery history, attached
    // and gated exactly as the delivery consumer: through `ctx.worker`, so no
    // tick runs while this module is off, and only where this composition runs
    // the module's workers.
    await startWebhookDeliveryRetention({
      runWorkers: webhooksRunWorkers,
      redis: webhooksRunWorkers ? ctx.cradle<WebhooksCradle>().redis : undefined,
      retention: ctx.cradle<WebhooksCradle>().webhookDeliveryRetention,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });

    await registerWebhooksAdminRoutes(app, {
      eventTypes: () => ctx.cradle<WebhooksCradle>().webhookEventRegistry.list(),
      // Lazily, even though the module owns this port: route *registration* runs
      // inside `buildServer` whatever the module's effective state is, so
      // destructuring the gate here would stop the next start instead of
      // stopping the routes (D-40).
      webhookService: lazyPort<WebhookService>(ctx, 'webhookService'),
      requireAdmin,
      resolveAdminUserId: (request) =>
        ctx.cradle<WebhooksCradle>().adminContextResolver(request).adminUserId,
    });
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  WebhookDelivery,
  Webhook,
];
