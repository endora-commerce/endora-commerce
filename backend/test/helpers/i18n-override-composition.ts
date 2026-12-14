import Fastify, { type FastifyInstance } from 'fastify';
import { asFunction, asValue } from 'awilix';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import type { LanguageReadPort, LanguageRecord } from '@endora-commerce/contracts';
import {
  createModuleContext,
  createModuleRegistrationSink,
  createRootContainer,
  registryCache,
} from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { registerModule } from '@endora-commerce/mod-i18n/backend';

/**
 * One `_i18n` composition, built by hand — spec 206 (WP-2) integration tests.
 *
 * "Two backend processes" is what the cross-process tests need, and a whole
 * `setupBackendServer` per process is both far heavier than the property and
 * impossible twice in one worker (it owns process-wide singletons). So this
 * composes **only** `_i18n` over a root container of its own — the same
 * `registerModule` a root calls — with the collaborators a root supplies:
 *
 *   - `emFactory`                  — the caller's ORM (one per "process" when the
 *                                    test counts queries per process);
 *   - `redis` / `redisSubscriber`  — the publisher and the shared subscriber
 *                                    connection, the names every module uses;
 *   - `lifecycleManifestRegistry`  — the manifests the reconcile walks, `origin`
 *                                    included so overlay override files are found;
 *   - `resolvedModuleRegistry`     — the same manifests as the composition's
 *                                    resolved registry, which is what the
 *                                    `_i18n reload` CLI command walks; re-read on
 *                                    every resolution so a test can move a
 *                                    fixture between two reloads;
 *   - `languageReadPort`           — `listActive()` over a list the test controls;
 *   - `modulePresenceProbe`        — the two presence axes, read off the process
 *                                    registry cache, exactly as both roots build it;
 *   - `salesChannelResolutionPort` — the kernel's channel resolver; every id exists;
 *   - `requireAdmin`, `adminContextResolver`, `adminUserPreferencePort` — the
 *                                    route registrar's needs, inert here.
 *
 * After registration it drains the boot hooks and attaches the module's
 * plugins to a Fastify app, which is where `_i18n` reconciles (see
 * `reconcile-timing.test.ts`). Whatever `_i18n` arms — its Redis subscription,
 * its `languages.changed` subscription — it arms in one of those two places.
 */

export interface I18nManifestEntryFixture {
  readonly manifest: {
    readonly id: string;
    readonly dependencies?: readonly string[];
    readonly i18n?: { readonly bundlesDir: string; readonly overridesDir?: string };
  };
  readonly filePath: string;
  readonly origin: 'core' | 'overlay' | 'package';
}

export interface I18nCompositionOptions {
  readonly em: () => EntityManager;
  readonly redis: Redis;
  readonly redisSubscriber: Redis;
  readonly manifests?: () => readonly I18nManifestEntryFixture[];
  readonly activeLanguages?: () => LanguageRecord[];
  /**
   * The Command Bus a write resolves (spec 206 WP-9: a key rename on
   * reconcile). Absent, the composition has none, as before: a test that
   * writes nothing through a Command needs none.
   */
  readonly commandBus?: unknown;
}

export interface ComposedI18n {
  /** The composition's cradle, typed by the caller. */
  cradle<T extends object>(): T;
  /** The module's own context — what the host hands a `cliCommands` body. */
  readonly context: ModuleContext;
  readonly eventBus: EventBus;
  readonly app: FastifyInstance;
  close(): Promise<void>;
}

export async function composeI18n(opts: I18nCompositionOptions): Promise<ComposedI18n> {
  const container = createRootContainer();
  const sink = createModuleRegistrationSink();
  const eventBus = new EventBus();
  const languageReadPort: Pick<LanguageReadPort, 'listActive'> = {
    listActive: async () => opts.activeLanguages?.() ?? [],
  };

  container.register({
    emFactory: asValue(opts.em),
    redis: asValue(opts.redis),
    redisSubscriber: asValue(opts.redisSubscriber),
    eventBus: asValue(eventBus),
    lifecycleManifestRegistry: asValue(() =>
      opts.manifests ? { modules: new Map(opts.manifests().map((entry) => [entry.manifest.id, entry])) } : undefined,
    ),
    resolvedModuleRegistry: asFunction(() => opts.manifests?.() ?? []).transient(),
    languageReadPort: asValue(languageReadPort),
    modulePresenceProbe: asValue({
      isPlatformAvailable: (moduleId: string): boolean => registryCache.isEnabled(moduleId),
      isActivated: (moduleId: string): boolean => registryCache.activationValue(moduleId) ?? true,
      version: (): number => registryCache.presenceVersion(),
    }),
    // The kernel's channel resolver, which a root contributes: every channel
    // id an override names exists here, so a composed reconcile orphans no
    // channel override. The deriver reads the whole list once per run.
    salesChannelResolutionPort: asValue({
      getById: async (id: string) => ({ id }),
      listAll: async () => {
        const rows = (await opts.em().execute(
          `select distinct "sales_channel_id" as id from "translation_overrides" where "sales_channel_id" is not null`,
        )) as Array<{ id: string }>;
        return rows.map((row) => ({ id: row.id }));
      },
    }),
    requireAdmin: asValue(() => async () => undefined),
    adminContextResolver: asValue(() => ({ adminUserId: 'test-admin' })),
    adminUserPreferencePort: asValue({ setPreferredLanguage: async () => ({}) }),
    ...(opts.commandBus === undefined ? {} : { commandBus: asValue(opts.commandBus) }),
  });

  const ctx = createModuleContext({
    module: { id: '_i18n', version: '1.0.0' },
    container,
    eventBus,
    sink,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
  registerModule(ctx);
  for (const hook of sink.bootHooks) await hook();

  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  for (const plugin of sink.plugins) await app.register(plugin);
  await app.ready();

  return {
    cradle: <T extends object>() => ctx.cradle<T>(),
    context: ctx,
    eventBus,
    app,
    close: async () => {
      for (const unsubscribe of sink.unsubscribes) unsubscribe();
      await app.close();
    },
  };
}

/** Resolve once `client` has finished its handshake (issue #250's rule). */
export async function redisReady(client: Redis): Promise<void> {
  if (client.status === 'ready') return;
  await new Promise<void>((resolve, reject) => {
    client.once('ready', () => resolve());
    client.once('error', reject);
  });
}

/**
 * Insert one override row the way a WP-3 Command will: the row, then the
 * revision sequence bumped, in one statement pair. Raw SQL on purpose — the
 * entity class is WP-2's, and these tests describe the table, not the class.
 */
export async function insertOverride(
  em: EntityManager,
  row: {
    readonly namespace: string;
    readonly key: string;
    readonly language: string;
    readonly salesChannelId?: string | null;
    readonly shape?: 'message' | 'plural';
    readonly forms: Readonly<Record<string, string>>;
    readonly baseHash?: string;
    readonly status?: 'current' | 'base_changed' | 'incompatible' | 'orphaned';
    readonly surface?: 'platform' | 'storefront';
  },
): Promise<string> {
  const rows = (await em.execute(
    `insert into "translation_overrides" ` +
      `("id", "surface", "namespace", "key", "language", "sales_channel_id", "shape", "forms", "base_hash", "status", "revision", "created_at", "updated_at") ` +
      `values (gen_random_uuid(), ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, 1, now(), now()) returning "id"`,
    [
      row.surface ?? 'platform',
      row.namespace,
      row.key,
      row.language,
      row.salesChannelId ?? null,
      row.shape ?? 'message',
      JSON.stringify(row.forms),
      row.baseHash ?? '0'.repeat(64),
      row.status ?? 'current',
    ],
  )) as Array<{ id: string }>;
  await bumpOverrideRevision(em);
  return rows[0]!.id;
}

/**
 * Bump the override revision as an override Command does: one counter row,
 * updated on the caller's connection, so it commits with the caller's rows.
 */
export async function bumpOverrideRevision(em: EntityManager): Promise<number> {
  const rows = (await em.execute(
    `update "translation_override_revision" set "value" = "value" + 1 where "id" = 1 returning "value"`,
  )) as Array<{ value: string | number }>;
  return Number(rows[0]!.value);
}

/** Remove every override row of the given namespaces. */
export async function deleteOverrides(em: EntityManager, namespaces: readonly string[]): Promise<void> {
  if (namespaces.length === 0) return;
  await em.execute(
    `delete from "translation_overrides" where "namespace" in (${namespaces.map(() => '?').join(', ')})`,
    [...namespaces],
  );
}
