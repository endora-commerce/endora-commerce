import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  StorefrontTranslationOverridesQuerySchema,
  type StorefrontTranslationOverridesResponse,
} from '@endora-commerce/contracts';
import { currentSalesChannel } from '@endora-commerce/platform/kernel';
import type { StorefrontDelta } from './services/storefront-delta.js';

/**
 * Spec 206 WP-7 — the storefront delivery route (`contracts/http-api.md`
 * § *Public — storefront delivery*, research R8.4, FR-008 a, FR-054):
 *
 *   GET /api/v1/i18n/storefront-overrides?language=<lang>[&salesChannel=<code>]
 *
 * No session. It serves only the operator's storefront wording of one
 * language — overlay files, instance overrides and the channel's overrides,
 * plural groups expanded — never a shipped default, an English fallback or a
 * platform key. The channel is the one the sales-channel middleware resolved
 * for this request (`X-Sales-Channel`, or the `salesChannel` query it already
 * honours on non-admin paths; Principle XII): this route never reads a
 * channel of its own.
 *
 * The route is `salesChannelAccess: 'open'` (ruling on #2449), which skips
 * feature 154's channel access check entirely: **any caller can name any
 * active channel** and read that channel's override wording. That is
 * accepted because interface wording is not protected content — a sign-in-only
 * channel needs its texts on its sign-in page, and the storefront reads them
 * anonymously through its shared data cache, as it reads `dictionary`,
 * `i18n/config` and the brand tokens. It follows that operators must not put
 * confidential information into storefront translation overrides. Whoever the caller is, the resolved
 * channel is used — R16's administrator rule is about API replies, and this is
 * the storefront surface (owner ruling on WP-7).
 *
 * A language that is not enabled answers 200 with no entries (FR-010: its
 * overrides are kept and not applied). The answer is cacheable: `ETag` over
 * the answer, `If-None-Match` compared weakly, `Cache-Control: public,
 * max-age=60`; the storefront's own data cache is dropped by tag on a write.
 */

export const STOREFRONT_OVERRIDES_PATH = '/api/v1/i18n/storefront-overrides';

export interface StorefrontDeliveryDeps {
  /** The delta of a language on a channel (`null`: instance wording only). */
  readonly delta: (language: string, salesChannelId: string | null) => Promise<StorefrontDelta>;
}

export async function registerStorefrontDeliveryRoutes(app: FastifyInstance, deps: StorefrontDeliveryDeps): Promise<void> {
  app.get(
    STOREFRONT_OVERRIDES_PATH,
    { config: { salesChannelAccess: 'open' } },
    async (request, reply: FastifyReply): Promise<{ data: StorefrontTranslationOverridesResponse['data'] } | undefined> => {
      const { language } = StorefrontTranslationOverridesQuerySchema.parse(request.query ?? {});
      const channel = currentSalesChannel();
      const delta = await deps.delta(language, channel?.id ?? null);
      // The channel's code is part of the answer, so of its tag.
      const etag = `"${delta.etag.slice(1, -1)}.${channel?.code ?? '-'}"`;
      reply.header('ETag', etag);
      // The answer follows the resolved channel, which the header or the host
      // map can name without changing the URL; a shared cache must key on both.
      // A bound API key resolves it from its binding, which nothing in the
      // request but its credential shows: that answer is never shared.
      if (boundApiKey(request)) {
        reply.header('Cache-Control', 'private, max-age=60');
        reply.header('Vary', 'X-Sales-Channel, Host, Authorization');
      } else {
        reply.header('Cache-Control', 'public, max-age=60');
        reply.header('Vary', 'X-Sales-Channel, Host');
      }
      if (ifNoneMatchHits(request, etag)) {
        reply.code(304).send();
        return undefined;
      }
      return {
        data: {
          language,
          channel: channel?.code ?? null,
          revision: delta.revision,
          entries: delta.entries,
        },
      };
    },
  );
}

/** Whether a bound API key is the actor — the middleware's step 0 resolves its channel from the binding. */
function boundApiKey(request: FastifyRequest): boolean {
  const actor = (request as FastifyRequest & { actor?: { kind?: string; salesChannelId?: string | null } }).actor;
  return actor?.kind === 'api_key' && Boolean(actor.salesChannelId);
}

/** `If-None-Match` names `etag`, by weak comparison (RFC 9110 §13.1.2), as the bundle route reads it. */
function ifNoneMatchHits(request: FastifyRequest, etag: string): boolean {
  const header = request.headers['if-none-match'];
  if (typeof header !== 'string') return false;
  const opaque = etag.replace(/^W\//, '');
  return header.split(',').some((raw) => {
    const tag = raw.trim();
    return tag === '*' || tag.replace(/^W\//, '') === opaque;
  });
}
