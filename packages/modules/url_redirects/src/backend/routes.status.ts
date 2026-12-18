import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance } from 'fastify';
import {
  URL_REDIRECT_PATTERNS_PER_CHANNEL,
  URL_REDIRECT_RULES_PER_CHANNEL,
  type UrlRedirectChannelStatus,
} from '@endora-commerce/contracts';
import type { RequireAdminFactory, SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import { UrlRedirectChannelState } from './entities/url-redirect-channel-state.entity.js';

export interface UrlRedirectStatusRoutesDeps {
  readonly emFactory: () => EntityManager;
  readonly requireAdmin: RequireAdminFactory;
  readonly channels: Pick<SalesChannelResolutionPort, 'listAll'>;
}

const BASE = '/api/v1/admin/url-redirects';

/** A stored warning (`{ ruleId, code }`) or the trailing `{ truncated }` count. */
type StoredWarning = { ruleId?: unknown; code?: unknown; truncated?: unknown };

/**
 * `GET /api/v1/admin/url-redirects/channels` (`contracts/admin-api.md` §4) — per channel: the last
 * compile's revision, time, counts and warnings, and how much of the per-channel limits its rules
 * use (an all-channels rule counts against every channel).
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
    const data: UrlRedirectChannelStatus[] = channels.map((channel) => {
      const state = states.get(channel.id);
      const own = usage.find((row) => row.channel_id === channel.id);
      const stored = (state?.warnings ?? []) as StoredWarning[];
      const warnings = stored
        .filter((w) => typeof w.code === 'string')
        .map((w) => ({ ruleId: typeof w.ruleId === 'string' ? w.ruleId : null, code: w.code as string }));
      const truncated = stored.find((w) => typeof w.truncated === 'number')?.truncated as number | undefined;
      return {
        salesChannelId: channel.id,
        code: channel.code,
        active: channel.active,
        anonymousAccess: channel.anonymousAccess,
        revision: state === undefined ? null : Number(state.revision),
        compiledAt: state === undefined ? null : state.compiledAt.toISOString(),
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
