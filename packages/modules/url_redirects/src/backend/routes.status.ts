import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance } from 'fastify';
import {
  URL_REDIRECT_PATTERNS_PER_CHANNEL,
  URL_REDIRECT_RULES_PER_CHANNEL,
  type UrlRedirectChannelStatus,
} from '@endora-commerce/contracts';
import type { RequireAdminFactory, SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { NEVER_COMPILED_HASH, UrlRedirectChannelState } from './entities/url-redirect-channel-state.entity.js';
import { UrlRedirectRule } from './entities/url-redirect-rule.entity.js';
import { loopRulesOf, loopWithOf } from './services/rule-standing.js';

export interface UrlRedirectStatusRoutesDeps {
  readonly emFactory: () => EntityManager;
  readonly requireAdmin: RequireAdminFactory;
  readonly channels: Pick<SalesChannelResolutionPort, 'listAll'>;
}

const BASE = '/api/v1/admin/url-redirects';

/** A stored warning (`{ ruleId, code }`, with `loopWith` on a loop) or the trailing `{ truncated }` count. */
type StoredWarning = { ruleId?: unknown; code?: unknown; truncated?: unknown; loopWith?: unknown };

/**
 * `GET /api/v1/admin/url-redirects/channels` (`contracts/admin-api.md` §4) — per channel: the last
 * compile's revision, time, counts and warnings, and how much of the per-channel limits its rules
 * use (an all-channels rule counts against every channel). Each rule warning names its rule by the
 * source as written and its language, read from the rule as stored now (designer review S12).
 */
export async function registerUrlRedirectStatusRoutes(app: FastifyInstance, deps: UrlRedirectStatusRoutesDeps): Promise<void> {
  app.get(`${BASE}/channels`, { preHandler: deps.requireAdmin('url_redirects:read') }, async () => {
    const em = deps.emFactory();
    const channels = await deps.channels.listAll();
    const states = new Map((await em.find(UrlRedirectChannelState, {})).map((state) => [state.salesChannelId, state]));
    const usage = await em.getConnection().execute<Array<{ channel_id: string | null; rules: string; patterns: string }>>(
      `select sales_channel_id::text as channel_id, count(*)::text as rules,
              count(*) filter (where match_type <> 'exact')::text as patterns
         from url_redirect_rules group by sales_channel_id`,
    );
    const shared = usage.find((row) => row.channel_id === null);
    const warnedIds = new Set<string>();
    for (const state of states.values()) {
      for (const w of state.warnings as StoredWarning[]) {
        if (typeof w.ruleId === 'string') warnedIds.add(w.ruleId);
        for (const id of loopRulesOf(w) ?? []) warnedIds.add(id);
      }
    }
    // At most 1 000 warnings per channel are stored; read their rules in batches of that size.
    const warned = new Map<string, UrlRedirectRule>();
    const ids = [...warnedIds];
    for (let i = 0; i < ids.length; i += 1_000) {
      for (const rule of await em.find(UrlRedirectRule, { id: { $in: ids.slice(i, i + 1_000) } })) warned.set(rule.id, rule);
    }
    const data: UrlRedirectChannelStatus[] = channels.map((channel) => {
      const state = states.get(channel.id);
      // A failure or a warning can precede the first compile: the row is there, the compile is not.
      const compiled = state?.publicHash === NEVER_COMPILED_HASH ? undefined : state;
      const own = usage.find((row) => row.channel_id === channel.id);
      const stored = (state?.warnings ?? []) as StoredWarning[];
      const warnings = stored
        .filter((w) => typeof w.code === 'string')
        .map((w) => {
          const ruleId = typeof w.ruleId === 'string' ? w.ruleId : null;
          const rule = ruleId === null ? undefined : warned.get(ruleId);
          const loopWith = loopWithOf(loopRulesOf(w), warned);
          return {
            ruleId,
            code: w.code as string,
            sourceDisplay: rule?.sourceDisplay ?? null,
            languageCode: rule?.languageCode ?? null,
            ...(loopWith === undefined ? {} : { loopWith }),
          };
        });
      const truncated = stored.find((w) => typeof w.truncated === 'number')?.truncated as number | undefined;
      return {
        salesChannelId: channel.id,
        code: channel.code,
        name: channel.name,
        active: channel.active,
        anonymousAccess: channel.anonymousAccess,
        revision: compiled === undefined ? null : Number(compiled.revision),
        compiledAt: compiled === undefined ? null : compiled.compiledAt.toISOString(),
        failedSince: state?.failedSince?.toISOString() ?? null,
        ruleCount: state?.ruleCount ?? 0,
        exactCount: state?.exactCount ?? 0,
        patternCount: state?.patternCount ?? 0,
        prefixCount: state?.prefixCount ?? 0,
        byteSize: state?.byteSize ?? 0,
        warnings,
        truncatedWarnings: truncated ?? 0,
        limits: {
          rules: { used: Number(own?.rules ?? 0) + Number(shared?.rules ?? 0), max: URL_REDIRECT_RULES_PER_CHANNEL },
          patterns: { used: Number(own?.patterns ?? 0) + Number(shared?.patterns ?? 0), max: URL_REDIRECT_PATTERNS_PER_CHANNEL },
        },
      };
    });
    return { data };
  });
}
