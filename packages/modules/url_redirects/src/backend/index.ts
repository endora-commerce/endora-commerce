import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { SettingWriteValidatorRegistryPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  effectiveState,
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
import { UrlRedirectRule } from './entities/url-redirect-rule.entity.js';
import { UrlRedirectTestResult } from './entities/url-redirect-test-result.entity.js';
import { UrlRedirectTestRun } from './entities/url-redirect-test-run.entity.js';
import { registerUrlRedirectAdminRoutes } from './routes.admin.js';
import { UrlAddressSourceRegistry } from './services/address-source-registry.js';
import { createUrlRedirectSettingsValidator } from './services/host-list-validator.js';
import { createCaseSensitivityValidator, type CaseVariantGroup } from './services/case-sensitivity-validator.js';
import { lockRules } from './services/natural-key.js';
import { RuleService } from './services/rule.service.js';
import { RuleValidator, type RuleValidatorChannel } from './services/rule-validator.js';

/**
 * `url_redirects` — composition root (`specs/213-url-redirects/`).
 *
 * PR-1 composes the rule core: the address-source registry owners push into, the validator, the
 * rule service over the Command Bus, the admin routes, and the settings write validator. The
 * compiler, the storefront map and resolve endpoints, the published ports, the workers and the
 * change-event subscribers arrive with the later phases of the feature.
 */
export interface UrlRedirectsCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly adminContextResolver: (request: FastifyRequest) => { adminUserId: string };
  readonly urlAddressSourceRegistry: UrlAddressSourceRegistry;
  readonly urlRedirectRuleValidator: RuleValidator;
  readonly urlRedirectRuleService: RuleService;
}

export function registerModule(ctx: ModuleContext): void {
  /** Every channel, as the validator reads it; resolved per call through the kernel's port. */
  const channels = async (): Promise<RuleValidatorChannel[]> =>
    (await lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').listAll()).map((channel) => ({
      id: channel.id,
      active: channel.active,
      anonymousAccess: channel.anonymousAccess,
      defaultLanguage: channel.defaultLanguage,
      prefixDefaultLanguage: channel.prefixDefaultLanguage,
      languages: channel.languages,
    }));

  ctx.di.register({
    // A **contribution registry**, and a plain `di.register` on purpose (the
    // `adminSearchProviderRegistry` precedent): `catalog`, `cms` and `blog` push their address
    // sources in from contribution-only boot hooks, which run whatever this module's effective
    // state is, so a `providePort` gate here would throw `MODULE_DISABLED` during composition
    // while URL redirects is switched off. The presence of each contributor is answered at
    // enumeration, through the kernel's effective state.
    urlAddressSourceRegistry: ctx
      .asFunction(() => new UrlAddressSourceRegistry((moduleId) => effectiveState.isPresent(moduleId)))
      .singleton(),

    urlRedirectRuleValidator: ctx
      .asFunction(
        ({ emFactory, urlAddressSourceRegistry }: UrlRedirectsCradle) =>
          new RuleValidator({
            channels,
            // The host's contribution, resolved per call, never captured.
            settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            registry: urlAddressSourceRegistry,
            store: {
              findIdByNaturalKeyHash: async (hash) =>
                (await emFactory().findOne(UrlRedirectRule, { naturalKeyHash: hash }))?.id ?? null,
              countInForce: async (channelIds) => {
                const em = emFactory();
                const out = new Map<string, { rules: number; patterns: number }>();
                for (const channelId of channelIds) {
                  const scope = { $or: [{ salesChannelId: channelId }, { salesChannelId: null }] };
                  const rules = await em.count(UrlRedirectRule, scope);
                  const patterns = await em.count(UrlRedirectRule, { ...scope, matchType: { $ne: 'exact' as const } });
                  out.set(channelId, { rules, patterns });
                }
                return out;
              },
              findCaseVariants: async (key, excludeId, em) => {
                const rows = await (em ?? emFactory()).find(UrlRedirectRule, {
                  enabled: true,
                  salesChannelId: key.salesChannelId,
                  languageCode: key.languageCode,
                  matchType: key.matchType,
                  sourceQueryKey: key.sourceQueryKey,
                  sourcePathFolded: key.sourcePathFolded,
                  sourcePath: { $ne: key.sourcePath },
                  ...(excludeId === null ? {} : { id: { $ne: excludeId } }),
                });
                return rows.map((row) => ({ id: row.id, sourcePath: row.sourcePath }));
              },
            },
          }),
      )
      .singleton(),

    urlRedirectRuleService: ctx
      .asFunction(
        ({ emFactory, commandBus, urlRedirectRuleValidator, urlAddressSourceRegistry }: UrlRedirectsCradle) =>
          new RuleService({
            emFactory,
            commandBus,
            validator: urlRedirectRuleValidator,
            registry: urlAddressSourceRegistry,
            channels,
          }),
      )
      .singleton(),
  });

  ctx.routes(async (app) => {
    const { urlRedirectRuleService, requireAdmin, adminContextResolver } = ctx.cradle<UrlRedirectsCradle>();
    await registerUrlRedirectAdminRoutes(app, {
      rules: urlRedirectRuleService,
      requireAdmin,
      resolveAdminContext: adminContextResolver,
    });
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
