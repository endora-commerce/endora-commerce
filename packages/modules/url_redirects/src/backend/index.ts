import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Queue } from 'bullmq';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import {
  URL_REDIRECTS_RULES_CHANGED_EVENT,
  type AdminI18nTranslatePort,
  type AdminUserReadPort,
  type SettingWriteValidatorRegistryPort,
  type SettingsValueChangedPayload,
  type UrlRedirectMapPort,
  type UrlRedirectRuleCommandPort,
  type UrlRedirectRuleReadPort,
  type UrlRedirectRulesChangedEvent,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { checkOutboundDestination } from '@endora-commerce/platform/http';
import type { EventBus } from '@endora-commerce/platform/events';
import {
  effectiveState,
  enterSystemScope,
  lazyPort,
  type ModuleContext,
  type RequireAdminFactory,
  type SalesChannelResolutionPort,
  type SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { UrlRedirectChannelState } from './entities/url-redirect-channel-state.entity.js';
import { UrlRedirectImport } from './entities/url-redirect-import.entity.js';
import { UrlRedirectKnownAddress } from './entities/url-redirect-known-address.entity.js';
import { UrlRedirectNotFoundPath } from './entities/url-redirect-not-found-path.entity.js';
import { UrlRedirectOperation } from './entities/url-redirect-operation.entity.js';
import { UrlRedirectRule } from './entities/url-redirect-rule.entity.js';
import { UrlRedirectTestResult } from './entities/url-redirect-test-result.entity.js';
import { UrlRedirectTestRun } from './entities/url-redirect-test-run.entity.js';
import { registerUrlRedirectAdminRoutes } from './routes.admin.js';
import { createAdminNameReader } from './services/admin-names.js';
import { BulkDeletionService } from './services/bulk-deletion.service.js';
import { registerUrlRedirectStatusRoutes } from './routes.status.js';
import { registerUrlRedirectStorefrontRoutes } from './routes.storefront.js';
import { registerUrlRedirectTesterRoutes } from './routes.tester.js';
import { UrlAddressSourceRegistry, type AddressSourceEntry } from './services/address-source-registry.js';
import {
  CompileScheduler,
  RedirectCompileService,
  URL_REDIRECTS_COMPILE_QUEUE,
  type CompileQueue,
} from './services/compile-service.js';
import { ChangeBatch, mayChangeCompiled, URL_REDIRECTS_CHANGES_COLLECTED_EVENT } from './services/change-batch.js';
import { createUrlRedirectMapPort, RedirectMapStore } from './services/map-store.js';
import { createUrlRedirectSettingsValidator, URL_REDIRECT_SETTING_CODES } from './services/host-list-validator.js';
import { createCaseSensitivityValidator, type CaseVariantGroup } from './services/case-sensitivity-validator.js';
import { lockRules } from './services/natural-key.js';
import { RuleService } from './services/rule.service.js';
import { RuleImportService, type RuleImportChannel } from './services/rule-import.js';
import { readRulesAtSources } from './services/rules-at-sources.js';
import { createSnapshotReader } from './services/rule-standing.js';
import { forgetMapsOnPresenceChange } from './services/reactivation.js';
import { ResolveLimiter } from './services/resolve-limiter.js';
import { createResolveHitCounter, RedirectResolveService } from './services/resolve.service.js';
import { createRuleValidatorStore, RuleValidator } from './services/rule-validator.js';
import { makePurgeAutomaticCommand, makeRecordAutomaticCommand } from './commands/automatic.commands.js';
import {
  AddressReconcileService,
  ReconcileBaselineTracker,
  RedisReconcileState,
  type ReconcileState,
} from './services/address-reconcile.js';
import { createKnownAddressStore } from './services/known-addresses.js';
import { createNotFoundTable, NotFoundLogService } from './services/not-found-log.js';
import { RedisTelemetryStore, TelemetryService } from './services/telemetry.service.js';
import { startCompileWorker } from './workers/compile.worker.js';
import { createTestRunStore } from './services/test-run-store.js';
import { TesterHttp } from './services/tester-http.js';
import { createFormerKeyLookup } from './services/former-key-lookup.js';
import { TesterService } from './services/tester.service.js';
import {
  createRedisHostSchedule,
  createTestRunQueue,
  executeTestRun,
  HostRateLimiter,
  startTestRunWorker,
  TEST_RUN_JOB,
  type TestRunDeps,
  type TestRunJobData,
  type TestRunQueue,
} from './workers/test-run.worker.js';
import {
  createReconcileQueue,
  ReconcileScheduler,
  pendingMembers,
  runReconcileJob,
  startReconcileWorker,
  type ReconcileQueue,
} from './workers/reconcile.worker.js';
import type { Job } from 'bullmq';
import {
  clearImportPreStateBatch,
  createMaintenanceQueue,
  deleteExpiredOperations,
  deleteExpiredTestRuns,
  markStaleTestRunsFailed,
  startMaintenanceWorker,
  trackedEntityIds,
  UrlRedirectMaintenanceService,
  type MaintenanceQueue,
} from './workers/maintenance.worker.js';

/**
 * `url_redirects` — composition root (`specs/213-url-redirects/`).
 *
 * The rule core (the address-source registry owners push into, the validator, the rule service
 * over the Command Bus, the admin routes, the settings write validator) and the compile: the
 * compile service and its queue, the serving copy of both tiers, `urlRedirectMapPort`, and the
 * subscriptions that ask for a compile.
 */
export interface UrlRedirectsCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly adminContextResolver: (request: FastifyRequest) => { adminUserId: string };
  readonly urlAddressSourceRegistry: UrlAddressSourceRegistry;
  readonly urlRedirectRuleValidator: RuleValidator;
  readonly urlRedirectRuleService: RuleService;
  readonly urlRedirectImportService: RuleImportService;
  /** The bulk deletions an operator can undo (owner ruling OD-1, research R-22). */
  readonly urlRedirectBulkDeletionService: BulkDeletionService;
  readonly redis: Redis;
  readonly redisSubscriber: Redis;
  readonly eventBus: EventBus;
  readonly moduleQueueRedis: Redis | undefined;
  readonly processRunsWorkers: boolean;
  readonly urlRedirectMapStore: RedirectMapStore;
  readonly urlRedirectCompileQueue: CompileQueue | null;
  readonly urlRedirectCompileService: RedirectCompileService;
  readonly urlRedirectCompileScheduler: CompileScheduler;
  readonly urlRedirectResolveService: RedirectResolveService;
  readonly urlRedirectReconcileKeyPrefix: string;
  readonly urlRedirectReconcileState: ReconcileState;
  readonly urlRedirectReconcileQueue: ReconcileQueue | null;
  readonly urlRedirectReconcileScheduler: ReconcileScheduler;
  readonly urlRedirectBaselineTracker: ReconcileBaselineTracker;
  readonly urlRedirectReconcileService: AddressReconcileService;
  readonly urlRedirectMaintenanceQueue: MaintenanceQueue | null;
  readonly urlRedirectMaintenanceService: UrlRedirectMaintenanceService;
  /** One maintenance job, by its name: what the queue's consumer runs. */
  readonly urlRedirectMaintenanceProcessor: (job: Pick<Job, 'name'>) => Promise<void>;
  readonly urlRedirectTelemetryStore: RedisTelemetryStore;
  readonly urlRedirectTelemetryService: TelemetryService;
  readonly urlRedirectNotFoundLogService: NotFoundLogService;
  readonly urlRedirectTestRunQueue: TestRunQueue | null;
  readonly urlRedirectTestRunDeps: TestRunDeps;
  readonly urlRedirectTesterService: TesterService;
}

/** The settings whose change moves a compiled map (`url_redirects`' own and what the compile reads). */
const COMPILE_SETTING_CODES: ReadonlySet<string> = new Set([
  URL_REDIRECT_SETTING_CODES.CASE_SENSITIVE,
  URL_REDIRECT_SETTING_CODES.ALLOWED_EXTERNAL_HOSTS,
  URL_REDIRECT_SETTING_CODES.NOT_FOUND_LOG_ENABLED,
  'sales_channels.storefront_url',
  'blog.url_prefix',
  'blog.url_prefix_by_language',
  'blog.enabled',
]);

const TEST_RUN_SCOPE_REASON = 'url_redirects: carry out a live tester run, platform-global';
/** Owners are asked about this many addresses per `classifyPaths` call. */
const CLASSIFY_CHUNK = 1_000;

export function registerModule(ctx: ModuleContext): void {
  /** Every channel, as the validator reads it and with the code a file names it by; resolved per call through the kernel's port. */
  const channels = async (): Promise<RuleImportChannel[]> =>
    (await lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').listAll()).map((channel) => ({
      id: channel.id,
      code: channel.code,
      active: channel.active,
      anonymousAccess: channel.anonymousAccess,
      defaultLanguage: channel.defaultLanguage,
      prefixDefaultLanguage: channel.prefixDefaultLanguage,
      languages: channel.languages,
    }));

  /**
   * Administrator names beside an id (213 T160): `admin_users` is a `degrades-without` edge
   * (`manifest.ts`). Presence is probed on every call before the port is resolved; absent, the
   * names are null and the id stays.
   */
  const adminUserReadPort = lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort');
  const adminNames = createAdminNameReader({ isPresent: () => effectiveState.isPresent('admin_users'), admins: adminUserReadPort });

  const schedule = (channelIds: readonly string[] | null): Promise<void> =>
    ctx.cradle<UrlRedirectsCradle>().urlRedirectCompileScheduler.schedule(channelIds);

  // Issue #3196 — one compile and one reconcile per commit, not per event ({@link ChangeBatch}).
  const collected = new ChangeBatch();
  const signalCollected = (): void =>
    ctx
      .cradle<UrlRedirectsCradle>()
      .eventBus.emit(URL_REDIRECTS_CHANGES_COLLECTED_EVENT, { eventId: randomUUID(), occurredAt: new Date().toISOString() });

  /**
   * Each source's `changeEvents` ask for a compile of every channel — the event does not say
   * which channels the entity is on — and, for every present source that tracks moves and names
   * the event, the reconcile's fast path (research R-8), for the ids that source reads from the
   * payload (`pendingMembers`, T089a). Subscribed as each source registers, once per event name;
   * `ctx.subscribe` gates the handler on this module's presence, and the sources are listed when
   * the event arrives, so an absent owner's type is not reconciled.
   *
   * No compile for an event every present source naming it knows to change nothing compiled
   * (`mayChangeCompiled`, T144): a product's new description, for one ({@link mayChangeCompiled}).
   *
   * An event this module already compiles for with its own channel scope ({@link COMPILED_PER_CHANNEL},
   * subscribed below) asks here for the reconcile only: `sales_channels.membership_changed` names
   * its one channel, and the category source names it too (T041c).
   */
  const COMPILED_PER_CHANNEL: ReadonlySet<string> = new Set(['sales_channels.membership_changed']);
  const subscribedEvents = new Set<string>();
  const subscribeToSource = (entry: AddressSourceEntry): void => {
    for (const event of entry.source.changeEvents) {
      if (subscribedEvents.has(event)) continue;
      subscribedEvents.add(event);
      ctx.subscribe(event, (payload: unknown) => {
        const cradle = ctx.cradle<UrlRedirectsCradle>();
        const naming = cradle.urlAddressSourceRegistry
          .list()
          .map((e) => e.source)
          .filter((source) => source.changeEvents.includes(event));
        const tracking = naming.filter((source) => source.tracksMoves);
        for (const source of tracking) {
          collected.reconcile(source.entityType, pendingMembers(source, event, payload));
        }
        const compiles = !COMPILED_PER_CHANNEL.has(event) && mayChangeCompiled(naming, event, payload);
        if (compiles) collected.compile(null);
        if (compiles || tracking.length > 0) signalCollected();
      });
    }
  };

  ctx.di.register({
    // A **contribution registry**, and a plain `di.register` on purpose (the
    // `adminSearchProviderRegistry` precedent): `catalog`, `cms` and `blog` push their address
    // sources in from contribution-only boot hooks, which run whatever this module's effective
    // state is, so a `providePort` gate here would throw `MODULE_DISABLED` during composition
    // while URL redirects is switched off. The presence of each contributor is answered at
    // enumeration, through the kernel's effective state.
    urlAddressSourceRegistry: ctx
      .asFunction(() => new UrlAddressSourceRegistry((moduleId) => effectiveState.isPresent(moduleId), subscribeToSource))
      .singleton(),

    urlRedirectMapStore: ctx.asFunction(({ redis }: UrlRedirectsCradle) => new RedirectMapStore(redis)).singleton(),

    // `null` where the host gives this process no queue connection: the scheduler then drops the
    // serving copies instead, and the next map read compiles.
    urlRedirectCompileQueue: ctx
      .asFunction(({ moduleQueueRedis }: UrlRedirectsCradle): CompileQueue | null =>
        moduleQueueRedis === undefined
          ? null
          : new Queue(URL_REDIRECTS_COMPILE_QUEUE, {
              connection: moduleQueueRedis,
              defaultJobOptions: { removeOnComplete: true, removeOnFail: true, attempts: 3, backoff: { type: 'exponential', delay: 2_000 } },
            }),
      )
      .singleton(),

    urlRedirectCompileService: ctx
      .asFunction(
        ({ emFactory, urlRedirectRuleValidator, urlAddressSourceRegistry, urlRedirectMapStore, eventBus }: UrlRedirectsCradle) =>
          new RedirectCompileService({
            emFactory,
            channels,
            validator: urlRedirectRuleValidator,
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            sources: urlAddressSourceRegistry,
            store: urlRedirectMapStore,
            emit: (event, payload) => eventBus.emit(event as never, payload as never),
            presentOwners: () =>
              urlAddressSourceRegistry
                .registered()
                .map((entry) => entry.contributorModuleId)
                .filter((moduleId) => effectiveState.isPresent(moduleId)),
          }),
      )
      .singleton(),

    urlRedirectCompileScheduler: ctx
      .asFunction(
        ({ urlRedirectMapStore }: UrlRedirectsCradle) =>
          new CompileScheduler({
            queue: () => ctx.cradle<UrlRedirectsCradle>().urlRedirectCompileQueue,
            channelIds: async () => (await channels()).map((channel) => channel.id),
            store: urlRedirectMapStore,
            log: { warn: (obj, msg) => ctx.log.warn(obj, msg) },
          }),
      )
      .singleton(),

    // The lazy resolve (T040a): the lazy set, the owners' visitor checks, the visitor limiter.
    urlRedirectResolveService: ctx
      .asFunction(
        ({ redis, urlRedirectCompileService, urlAddressSourceRegistry }: UrlRedirectsCradle) =>
          new RedirectResolveService({
            compile: urlRedirectCompileService,
            sources: urlAddressSourceRegistry,
            channels,
            limiter: new ResolveLimiter({ redis, log: { error: (obj, msg) => ctx.log.error(obj, msg) } }),
            hits: createResolveHitCounter(redis),
            log: { error: (obj, msg) => ctx.log.error(obj, msg) },
          }),
      )
      .singleton(),

    // The automatic redirects (research R-8, T089): the reconcile, its queue and Redis state, the
    // baseline marks on a return to present, and the daily maintenance with the purge.
    urlRedirectReconcileKeyPrefix: ctx.asValue('url_redirects:'),
    urlRedirectReconcileState: ctx
      .asFunction(({ redis, urlRedirectReconcileKeyPrefix }: UrlRedirectsCradle) => new RedisReconcileState(redis, urlRedirectReconcileKeyPrefix))
      .singleton(),
    urlRedirectReconcileQueue: ctx
      .asFunction(({ moduleQueueRedis }: UrlRedirectsCradle): ReconcileQueue | null =>
        moduleQueueRedis === undefined ? null : createReconcileQueue(moduleQueueRedis),
      )
      .singleton(),
    urlRedirectReconcileScheduler: ctx
      .asFunction(
        ({ urlRedirectReconcileState }: UrlRedirectsCradle) =>
          new ReconcileScheduler({
            queue: () => ctx.cradle<UrlRedirectsCradle>().urlRedirectReconcileQueue,
            state: urlRedirectReconcileState,
            log: { warn: (obj, msg) => ctx.log.warn(obj, msg) },
          }),
      )
      .singleton(),
    urlRedirectBaselineTracker: ctx
      .asFunction(
        ({ urlAddressSourceRegistry, urlRedirectReconcileState }: UrlRedirectsCradle) =>
          new ReconcileBaselineTracker({
            isPresent: (moduleId) => effectiveState.isPresent(moduleId),
            tracking: () =>
              urlAddressSourceRegistry
                .registered()
                .filter((entry) => entry.source.tracksMoves)
                .map((entry) => ({ entityType: entry.source.entityType, contributorModuleId: entry.contributorModuleId })),
            mark: (types) => urlRedirectReconcileState.markBaseline(types),
          }),
      )
      .singleton(),
    urlRedirectReconcileService: ctx
      .asFunction(
        ({ emFactory, commandBus, urlAddressSourceRegistry, urlRedirectReconcileState, urlRedirectReconcileScheduler, urlRedirectBaselineTracker }: UrlRedirectsCradle) =>
          new AddressReconcileService({
            registry: urlAddressSourceRegistry,
            channels,
            automaticEnabled: async (channelIds) => {
              const settings = lazyPort<SettingsReadPort>(ctx, 'settingsReadPort');
              const out = new Map<string, boolean>();
              for (const channelId of channelIds) {
                const value = (await settings.getMany([URL_REDIRECT_SETTING_CODES.AUTOMATIC_ENABLED], channelId)).get(URL_REDIRECT_SETTING_CODES.AUTOMATIC_ENABLED);
                // On by default (manifest); only a stored `false` switches it off.
                out.set(channelId, !(value !== undefined && value.ok && value.value === false));
              }
              return out;
            },
            known: createKnownAddressStore(emFactory),
            record: (input) => commandBus.run(makeRecordAutomaticCommand(input)),
            state: urlRedirectReconcileState,
            retry: (entityType) => urlRedirectReconcileScheduler.retry(entityType),
            beforeRun: () => urlRedirectBaselineTracker.check(),
            log: { warn: (obj, msg) => ctx.log.warn(obj, msg) },
          }),
      )
      .singleton(),
    urlRedirectMaintenanceQueue: ctx
      .asFunction(({ moduleQueueRedis }: UrlRedirectsCradle): MaintenanceQueue | null =>
        moduleQueueRedis === undefined ? null : createMaintenanceQueue(moduleQueueRedis),
      )
      .singleton(),
    urlRedirectMaintenanceService: ctx
      .asFunction(({ emFactory, commandBus, urlAddressSourceRegistry, urlRedirectTelemetryStore }: UrlRedirectsCradle) => {
        const table = createNotFoundTable(emFactory);
        const channelIds = async () => (await channels()).map((channel) => channel.id);
        return new UrlRedirectMaintenanceService({
          registry: urlAddressSourceRegistry,
          trackedIds: (entityType, after, limit) => trackedEntityIds(emFactory(), entityType, after, limit),
          purge: (input) => commandBus.run(makePurgeAutomaticCommand(input)),
          deleteExpiredTestRuns: (limit) => deleteExpiredTestRuns(emFactory(), limit),
          // Bulk deletions past their 180 days, and imports' undo state of the same age (research R-22 §2).
          deleteExpiredOperations: (limit) => deleteExpiredOperations(emFactory(), limit),
          clearImportPreStates: (cutoff, limit) => clearImportPreStateBatch(emFactory(), cutoff, limit),
          failStaleTestRuns: (cutoff) => markStaleTestRunsFailed(emFactory(), cutoff),
          log: { error: (obj, msg) => ctx.log.error(obj, msg) },
          // The storefront's telemetry, every five minutes, and the not-found log's expiry (T095).
          telemetry: { channelIds, aggregates: urlRedirectTelemetryStore, table },
          expiry: {
            channelIds,
            table,
            retentionDays: async (channelId) => {
              const code = URL_REDIRECT_SETTING_CODES.NOT_FOUND_RETENTION_DAYS;
              const value = (await lazyPort<SettingsReadPort>(ctx, 'settingsReadPort').getMany([code], channelId)).get(code);
              return value !== undefined && value.ok && typeof value.value === 'number' && value.value > 0 ? value.value : null;
            },
          },
        });
      })
      .singleton(),
    urlRedirectMaintenanceProcessor: ctx
      .asFunction(({ urlRedirectMaintenanceService }: UrlRedirectsCradle) => (job: Pick<Job, 'name'>) => urlRedirectMaintenanceService.process(job))
      .singleton(),

    // The storefront's telemetry (T097): the Redis writers and the route's ingest, and the not-found
    // log the admin reads.
    urlRedirectTelemetryStore: ctx.asFunction(({ redis }: UrlRedirectsCradle) => new RedisTelemetryStore(redis)).singleton(),
    urlRedirectTelemetryService: ctx
      .asFunction(
        ({ urlRedirectTelemetryStore, urlRedirectCompileService, urlRedirectRuleValidator }: UrlRedirectsCradle) =>
          new TelemetryService({
            store: urlRedirectTelemetryStore,
            publicMap: (channelId) => urlRedirectCompileService.publicMap(channelId),
            channels,
            reservedSegments: () => urlRedirectRuleValidator.reservedStorefrontSegments(),
          }),
      )
      .singleton(),
    urlRedirectNotFoundLogService: ctx
      .asFunction(
        ({ emFactory, commandBus, urlRedirectTelemetryStore }: UrlRedirectsCradle) =>
          new NotFoundLogService({
            emFactory,
            commandBus,
            droppedLastDay: (channelId, now) => urlRedirectTelemetryStore.droppedLastDay(channelId, now),
          }),
      )
      .singleton(),

    // The tester (T105): the simulate over the compiled maps, the live runs, their queue and worker.
    urlRedirectTestRunQueue: ctx
      .asFunction(({ moduleQueueRedis }: UrlRedirectsCradle): TestRunQueue | null =>
        moduleQueueRedis === undefined ? null : createTestRunQueue(moduleQueueRedis),
      )
      .singleton(),
    urlRedirectTesterService: ctx
      .asFunction(
        ({ emFactory, commandBus, urlRedirectCompileService, urlAddressSourceRegistry }: UrlRedirectsCradle) =>
          new TesterService({
            channels,
            maps: urlRedirectCompileService,
            formerKeys: (channel) => createFormerKeyLookup({ sources: () => urlAddressSourceRegistry.list(), channel, chunk: CLASSIFY_CHUNK }),
            commandBus,
            emFactory,
            dispatch: (job) => dispatchTestRun(job),
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            check: (origin) => checkOutboundDestination(origin),
            adminNames,
          }),
      )
      .singleton(),
    urlRedirectTestRunDeps: ctx
      .asFunction(
        ({ emFactory, redis, urlRedirectTesterService }: UrlRedirectsCradle): TestRunDeps => ({
          store: createTestRunStore(emFactory),
          http: new TesterHttp(),
          limiter: new HostRateLimiter({ reserve: createRedisHostSchedule(redis) }),
          context: (run, rows) => urlRedirectTesterService.runContext(run, rows),
          log: { error: (obj, msg) => ctx.log.error(obj, msg) },
        }),
      )
      .singleton(),

    urlRedirectRuleValidator: ctx
      .asFunction(
        ({ emFactory, urlAddressSourceRegistry }: UrlRedirectsCradle) =>
          new RuleValidator({
            channels,
            // The host's contribution, resolved per call, never captured.
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            registry: urlAddressSourceRegistry,
            store: createRuleValidatorStore(emFactory),
          }),
      )
      .singleton(),

    urlRedirectRuleService: ctx
      .asFunction(
        ({ emFactory, commandBus, urlRedirectRuleValidator, urlAddressSourceRegistry, urlRedirectCompileService }: UrlRedirectsCradle) =>
          new RuleService({
            emFactory,
            commandBus,
            validator: urlRedirectRuleValidator,
            registry: urlAddressSourceRegistry,
            channels,
            // A rule's tier and health, from the last compile (T154).
            snapshots: createSnapshotReader({
              channels,
              maps: urlRedirectCompileService,
              state: (channelId) => emFactory().findOne(UrlRedirectChannelState, { salesChannelId: channelId }),
            }),
            defaultChannelId: async () => (await lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').getSystemDefault()).id,
          }),
      )
      .singleton(),

    // The file (T079): import, export, and the undo of an applied import.
    urlRedirectImportService: ctx
      .asFunction(
        ({ emFactory, commandBus, urlRedirectRuleValidator, urlAddressSourceRegistry, urlRedirectRuleService }: UrlRedirectsCradle) =>
          new RuleImportService({
            emFactory,
            commandBus,
            validator: urlRedirectRuleValidator,
            registry: urlAddressSourceRegistry,
            channels,
            graph: (drafts, em, removal, locked, registry) => urlRedirectRuleService.checkGraph(drafts, em, removal, locked, registry),
            // T081a — the report's sentences in the request's language, from this module's own
            // bundle (`specs/conventions/module-i18n.md`, case 1). Resolved per call; a key the
            // bundle lacks comes back as `url_redirects.<key>` and reads as a miss.
            translate: async (key, language, params) => {
              const sentence = await lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(
                'url_redirects',
                key,
                language,
                params === undefined ? undefined : { ...params },
              );
              return sentence === `url_redirects.${key}` ? null : sentence;
            },
          }),
      )
      .singleton(),

    // The undo of a bulk delete (owner ruling OD-1; research R-22).
    urlRedirectBulkDeletionService: ctx
      .asFunction(
        ({ emFactory, commandBus, urlRedirectRuleValidator, urlRedirectRuleService }: UrlRedirectsCradle) =>
          new BulkDeletionService({
            emFactory,
            commandBus,
            validator: urlRedirectRuleValidator,
            channels,
            graph: (drafts, em, removal, locked) => urlRedirectRuleService.checkGraph(drafts, em, removal, locked),
            adminNames,
          }),
      )
      .singleton(),
  });

  /**
   * `urlRedirectRuleReadPort` (`contracts/events-and-ports.md` §2) — the export the import/export
   * centre pages through. The ambient administrator is the viewer: a rule whose entity target they
   * may not see is left out and counted. `rulesAtSources` (issue #2682) is spec 214's
   * redirect-shadow read: rule ids and `applies` only. Gated: with this module off it answers
   * `MODULE_DISABLED`.
   */
  ctx.di.providePort<UrlRedirectRuleReadPort>(
    'urlRedirectRuleReadPort',
    ctx
      .asFunction(({ urlRedirectImportService, emFactory, urlRedirectRuleValidator }: UrlRedirectsCradle): UrlRedirectRuleReadPort => ({
        exportRows: (filter, cursor, limit) => urlRedirectImportService.exportRows(filter, cursor, limit),
        rulesAtSources: (salesChannelId, items, exceptTarget) =>
          readRulesAtSources(
            { emFactory, caseSensitivity: (channelIds) => urlRedirectRuleValidator.caseSensitivity(channelIds), channels },
            salesChannelId,
            items,
            exceptTarget,
          ),
      }))
      .singleton(),
  );

  /**
   * `urlRedirectRuleCommandPort` (composition item 2a) — one `url_redirect.import` Command per
   * apply, the ambient actor, no permission check: the import/export centre's route gate is the
   * caller's. Gated: with this module off it answers `MODULE_DISABLED`.
   */
  ctx.di.providePort<UrlRedirectRuleCommandPort>(
    'urlRedirectRuleCommandPort',
    ctx
      .asFunction(({ urlRedirectImportService }: UrlRedirectsCradle): UrlRedirectRuleCommandPort => ({
        importRules: (rows, options) => urlRedirectImportService.importRules(rows, options),
      }))
      .singleton(),
  );

  /**
   * `urlRedirectMapPort` (`contracts/events-and-ports.md` §2) — the public tier only, for `seo`'s
   * sitemaps. Gated: with this module off it answers `MODULE_DISABLED`.
   */
  ctx.di.providePort<UrlRedirectMapPort>(
    'urlRedirectMapPort',
    ctx
      .asFunction(({ urlRedirectCompileService }: UrlRedirectsCradle) =>
        createUrlRedirectMapPort({ publicMap: (channelId) => urlRedirectCompileService.publicMap(channelId) }),
      )
      .singleton(),
  );

  // What asks for a compile (T038): every committed rule Command, a channel's identity, lifecycle
  // or membership, and the settings the compile reads.
  ctx.subscribe(URL_REDIRECTS_RULES_CHANGED_EVENT, (payload) => schedule((payload as UrlRedirectRulesChangedEvent).salesChannelIds));
  for (const event of ['sales_channels.identity_changed', 'sales_channels.lifecycle_changed']) {
    ctx.subscribe(event, () => schedule(null));
  }
  ctx.subscribe('sales_channels.membership_changed', (payload) => {
    const channelId = (payload as { channelId?: unknown }).channelId;
    collected.compile(typeof channelId === 'string' ? [channelId] : null);
    signalCollected();
  });
  ctx.subscribe(URL_REDIRECTS_CHANGES_COLLECTED_EVENT, () =>
    collected.flush({
      schedule,
      reconcile: (entityType, ids) => ctx.cradle<UrlRedirectsCradle>().urlRedirectReconcileScheduler.changed(entityType, ids),
    }),
  );
  ctx.subscribe('settings.value_changed', (payload) => {
    const change = payload as SettingsValueChangedPayload;
    if (!COMPILE_SETTING_CODES.has(change.settingCode)) return;
    return schedule(change.globalValueUpdated ? null : change.salesChannelIds);
  });

  /**
   * A committed live run goes to its queue; where this process has no queue connection it is
   * carried out here, after the request that started it has its answer.
   */
  const dispatchTestRun = async (job: TestRunJobData): Promise<void> => {
    const cradle = ctx.cradle<UrlRedirectsCradle>();
    const queue = cradle.urlRedirectTestRunQueue;
    if (queue !== null) {
      await queue.add(TEST_RUN_JOB, job, { jobId: job.runId });
      return;
    }
    const deps = cradle.urlRedirectTestRunDeps;
    void enterSystemScope(TEST_RUN_SCOPE_REASON, () => executeTestRun(deps, job)).catch((err: unknown) => {
      ctx.log.error({ err, runId: job.runId }, 'url_redirects: a live tester run failed');
    });
  };

  /** Other processes' in-process map copies are dropped on the map-changed channel. */
  ctx.onBoot(async () => {
    // Presence first, outside anything that could catch it (issue #146). Booted off, the process
    // arms no subscriber; switched on later, its copies still expire on the store's TTL.
    if (!effectiveState.isPresent('url_redirects')) return;
    const { urlRedirectMapStore, redisSubscriber } = ctx.cradle<UrlRedirectsCradle>();
    await urlRedirectMapStore.start(redisSubscriber);
  });

  ctx.routes(async (app) => {
    const { urlRedirectRuleService, requireAdmin, adminContextResolver } = ctx.cradle<UrlRedirectsCradle>();
    await registerUrlRedirectAdminRoutes(app, {
      rules: urlRedirectRuleService,
      imports: ctx.cradle<UrlRedirectsCradle>().urlRedirectImportService,
      deletions: ctx.cradle<UrlRedirectsCradle>().urlRedirectBulkDeletionService,
      notFound: ctx.cradle<UrlRedirectsCradle>().urlRedirectNotFoundLogService,
      requireAdmin,
      resolveAdminContext: adminContextResolver,
    });
    await registerUrlRedirectStatusRoutes(app, {
      emFactory: ctx.cradle<UrlRedirectsCradle>().emFactory,
      requireAdmin,
      channels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
    });
    await registerUrlRedirectTesterRoutes(app, {
      tester: ctx.cradle<UrlRedirectsCradle>().urlRedirectTesterService,
      requireAdmin,
      resolveAdminContext: adminContextResolver,
    });
    await registerUrlRedirectStorefrontRoutes(app, {
      compile: ctx.cradle<UrlRedirectsCradle>().urlRedirectCompileService,
      resolve: ctx.cradle<UrlRedirectsCradle>().urlRedirectResolveService,
      telemetry: ctx.cradle<UrlRedirectsCradle>().urlRedirectTelemetryService,
    });

    // The compile consumer, where the host says this process consumes queues; `ctx.worker` stops
    // it with the module. One job at a time: two compiles of one channel wait on each other anyway.
    const cradle = ctx.cradle<UrlRedirectsCradle>();
    if (cradle.processRunsWorkers && cradle.moduleQueueRedis !== undefined) {
      startCompileWorker({
        connection: cradle.moduleQueueRedis,
        run: (channelId) => cradle.urlRedirectCompileService.compile(channelId),
        failed: (channelId, at) => cradle.urlRedirectCompileService.recordFailure(channelId, at),
        attach: (worker) => ctx.worker(worker, { logger: app.log }),
        log: { warn: (obj, msg) => ctx.log.warn(obj, msg), error: (obj, msg) => ctx.log.error(obj, msg) },
      });
    }
    app.addHook('onClose', async () => {
      await cradle.urlRedirectCompileQueue?.close();
    });

    // The automatic redirects' consumers (research R-8): the reconcile — a type's drain after a
    // change event and the 15-minute pass — and the maintenance: the daily purge and expiry, and the
    // five-minute telemetry persistence (research R-10).
    const reconcileQueue = cradle.urlRedirectReconcileQueue;
    const maintenanceQueue = cradle.urlRedirectMaintenanceQueue;
    if (cradle.processRunsWorkers && cradle.moduleQueueRedis !== undefined && reconcileQueue !== null && maintenanceQueue !== null) {
      await startReconcileWorker({
        connection: cradle.moduleQueueRedis,
        queue: reconcileQueue,
        run: (job) =>
          runReconcileJob(cradle.urlRedirectReconcileService, job, async () =>
            cradle.urlRedirectCompileScheduler.schedule(await cradle.urlRedirectCompileService.failedChannels()),
          ),
        attach: (worker) => ctx.worker(worker, { logger: app.log }),
        log: { error: (obj, msg) => ctx.log.error(obj, msg) },
      });
      await startMaintenanceWorker({
        connection: cradle.moduleQueueRedis,
        queue: maintenanceQueue,
        process: cradle.urlRedirectMaintenanceProcessor,
        attach: (worker) => ctx.worker(worker, { logger: app.log }),
        log: { error: (obj, msg) => ctx.log.error(obj, msg) },
      });
    }
    app.addHook('onClose', async () => {
      await reconcileQueue?.close();
      await maintenanceQueue?.close();
    });

    // The live tester's consumer (T105): two runs at a time in this process.
    const testRunQueue = cradle.urlRedirectTestRunQueue;
    if (cradle.processRunsWorkers && cradle.moduleQueueRedis !== undefined && testRunQueue !== null) {
      startTestRunWorker({
        connection: cradle.moduleQueueRedis,
        run: (job) => executeTestRun(cradle.urlRedirectTestRunDeps, job),
        attach: (worker) => ctx.worker(worker, { logger: app.log }),
        log: { error: (obj, msg) => ctx.log.error(obj, msg) },
      });
    }
    app.addHook('onClose', async () => {
      await testRunQueue?.close();
    });

    // A return to present — this module's or a tracking owner's — marks the next reconcile of the
    // affected types as a baseline (Story 4 scenario 6). Registered whatever the presence, like the
    // map drop below; the tracker is built now so it holds the presence of this moment.
    const tracker = cradle.urlRedirectBaselineTracker;
    const stopTracking = effectiveState.onPresenceInstalled(() => {
      tracker.check().catch((err: unknown) => {
        ctx.log.warn({ err }, 'url_redirects: could not mark the automatic redirects for a baseline after a return to present');
      });
    });
    app.addHook('onClose', async () => stopTracking());

    // This module back on (review S3), or a target's owner switched either way (issue #3068): the
    // serving maps are dropped and the next read compiles. Registered whatever the presence, on purpose.
    const stopForgetting = forgetMapsOnPresenceChange({
      isPresent: (moduleId) => effectiveState.isPresent(moduleId),
      onPresenceInstalled: (listener) => effectiveState.onPresenceInstalled(listener),
      owners: () => cradle.urlAddressSourceRegistry.registered().map((entry) => entry.contributorModuleId),
      forgetAll: async () => cradle.urlRedirectCompileService.forget((await channels()).map((channel) => channel.id)),
      // Issue #3113 — routes attach after every boot hook, so every owner has registered by now.
      forgetChangedSinceCompile: async () =>
        cradle.urlRedirectCompileService.forgetChangedSinceCompile((await channels()).map((channel) => channel.id)),
      log: { warn: (obj, msg) => ctx.log.warn(obj, msg) },
    });
    app.addHook('onClose', async () => stopForgetting());
  });

  /**
   * The host lists and the not-found retention range — a **contribution** to the `settings`
   * module's write-validator registry, and nothing else.
   *
   * Deliberately without a presence probe (the `seo` shape): the registry filters by contributor
   * when a write asks which validators answer for a code, so a validator registered while this
   * module is off is simply not enumerated, and one that was not registered because a probe
   * returned early would stay missing after the module was switched back on. It contributes an
   * inert descriptor, awaits nothing and touches no store.
   */
  ctx.onBoot(() => {
    const validators = lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry');
    validators.register(createUrlRedirectSettingsValidator());
    validators.register(
      createCaseSensitivityValidator({
        // On the settings write's transaction when it hands one over (T136): the lock below is held there.
        variantGroups: (salesChannelId, em) =>
          findCaseVariantGroups(em === undefined ? ctx.cradle<UrlRedirectsCradle>().emFactory() : (em as EntityManager), salesChannelId),
        lockRules: (em) => lockRules(em as EntityManager),
      }),
    );
  });
}

/** The module's persisted entity classes, as one array and no named class export (D-168). */
export const entities = [
  UrlRedirectRule,
  UrlRedirectChannelState,
  UrlRedirectImport,
  UrlRedirectNotFoundPath,
  UrlRedirectTestRun,
  UrlRedirectTestResult,
  UrlRedirectKnownAddress,
  UrlRedirectOperation,
];

/**
 * The case-variant groups among the enabled rules a channel holds — its own and the all-channels
 * rules, each scope on its own (owner ruling OD-2). At most 50 groups: enough to act on.
 */
async function findCaseVariantGroups(em: EntityManager, salesChannelId: string): Promise<CaseVariantGroup[]> {
  const rows = (await em.execute(
    `select "sales_channel_id", "language_code", "match_type", "source_query_key", "source_path_folded",
            json_agg(json_build_object('id', "id", 'sourcePath', "source_path") order by "source_path") as "rules"
       from "url_redirect_rules"
      where "enabled" and ("sales_channel_id" = ? or "sales_channel_id" is null)
      group by 1, 2, 3, 4, 5
     having count(distinct "source_path") > 1
      order by 5
      limit 50`,
    [salesChannelId],
  )) as Array<{
    sales_channel_id: string | null;
    language_code: string | null;
    match_type: 'exact' | 'prefix' | 'pattern';
    source_path_folded: string;
    rules: Array<{ id: string; sourcePath: string }>;
  }>;
  return rows.map((row) => ({
    salesChannelId: row.sales_channel_id,
    languageCode: row.language_code,
    matchType: row.match_type,
    sourcePathFolded: row.source_path_folded,
    rules: row.rules,
  }));
}
