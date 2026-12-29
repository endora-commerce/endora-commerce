import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import { z } from 'zod';
import {
  ERROR_CODES,
  createProductFeedRequestSchema,
  csvCell,
  csvDownload,
  duplicateProductFeedRequestSchema,
  feedRunIssueReasonSchema,
  feedScheduleSchema,
  listQuerySchema,
  productSelectionPreviewRequestSchema,
  updateProductFeedRequestSchema,
  isUuidShape,
  type CatalogProductReadPort,
  type FeedRunIssue as FeedRunIssueView,
  type FeedRunIssueListResponse,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { PRODUCT_FEEDS_READ_PERMISSION, PRODUCT_FEEDS_WRITE_PERMISSION } from '../manifest.js';
import { FeedArtefact } from './entities/feed-artefact.entity.js';
import { FeedRun } from './entities/feed-run.entity.js';
import { FeedRunIssue } from './entities/feed-run-issue.entity.js';
import type { ArtefactStorageBackend, ArtefactStorePort } from './services/artefact-store.js';
import type { FeedTokenCache } from './services/feed-cache-invalidator.js';
import type { ProductFeedService } from './services/product-feed.service.js';
import {
  ChannelUnavailableError,
  UnknownSelectionFieldError,
  type ProductSelectionService,
} from './services/product-selection.service.js';
import { toFeedDto, toRunDto } from './services/feed-dto.js';
import { scheduleInvalidError, scheduleProblemOfIssue } from './services/schedule-refusal.js';
import { artefactFilename } from './services/artefact-filename.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type {
  ProductFeedRefusalPreHandler,
  ProductFeedViewer,
  RefuseRestrictedProductFeedAction,
} from './product-visibility-refusal.js';
import { collectVisibleIssues, keepVisibleIssues, RUN_ISSUE_WALK_PAGE } from './services/run-issue-visibility.js';

/**
 * Admin HTTP surface for the Product Feed module — feature 067
 * (contracts/admin-feeds.md §1, admin-runs.md §1).
 *
 *   GET    /api/v1/admin/product-feeds
 *   POST   /api/v1/admin/product-feeds
 *   GET    /api/v1/admin/product-feeds/:id
 *   PATCH  /api/v1/admin/product-feeds/:id
 *   DELETE /api/v1/admin/product-feeds/:id
 *   POST   /api/v1/admin/product-feeds/:id/duplicate
 *   POST   /api/v1/admin/product-feeds/:id/generate
 *   POST   /api/v1/admin/product-feeds/:id/token/rotate
 *   POST   /api/v1/admin/product-feeds/:id/token/revoke
 *   GET    /api/v1/admin/product-feeds/:id/runs
 *   GET    /api/v1/admin/product-feeds/:id/runs/:runId
 *   GET    /api/v1/admin/product-feeds/:id/runs/:runId/issues
 *   GET    /api/v1/admin/product-feeds/:id/runs/:runId/issues/export
 *   GET    /api/v1/admin/product-feeds/:id/runs/:runId/artefact
 *   GET    /api/v1/admin/product-feeds/:id/artefact
 *   GET    /api/v1/admin/product-feeds/:id/price-book-options
 *   POST   /api/v1/admin/feed-previews/selection
 *
 * The feed-template surface lives in `routes.templates.ts`.
 *
 * **Downloads require `product_feeds:write`, not `:read`** (FR-051, US6 AS-7).
 * An artefact carries resolved prices for the whole selection; a read-only
 * operator can see that a run succeeded, and why items were skipped, without
 * being handed the priced catalogue.
 *
 * Every async handler `return`s its reply. `inject()` masks a missing return;
 * over a real socket the same handler crash-loops with `ERR_HTTP_HEADERS_SENT`.
 */

export interface ProductFeedsAdminRoutesDeps {
  requireAdmin: RequireAdminFactory;
  /**
   * Spec 202 (FR-087, TM-22) — refuses a restricted administrator create, duplicate, token rotate
   * and both downloads. Placed second, after `requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION)`.
   */
  refuseRestricted: RefuseRestrictedProductFeedAction;
  /**
   * Spec 202 D32 (FR-110) — refuses a restricted administrator a `PATCH` that changes what the feed
   * selects or prices, after comparing the body with the stored feed (`PRODUCT_FEED_SELECTION_FIELDS`).
   */
  refuseRestrictedSelectionChange: ProductFeedRefusalPreHandler;
  /**
   * Spec 202 (FR-105 – FR-107, TM-22) — the acting administrator's view: the token view of every
   * feed answer (masked for a restricted administrator), and the narrower of the selection preview,
   * the issue list and the issue export. Asked first in the handler; a failure is not caught.
   */
  viewer: ProductFeedViewer;
  emFactory: () => EntityManager;
  feeds: ProductFeedService;
  selection: ProductSelectionService;
  /** Spec 202 FR-107 — whether an issue's product and variant still exist; read only to narrow. */
  catalogProducts: Pick<CatalogProductReadPort, 'findByIds' | 'listVariantsByProductIds'>;
  artefactStore: ArtefactStorePort;
  tokenCache: FeedTokenCache;
  /** Enqueues the generation job. A no-op producer still answers 202 (FR-032). */
  enqueueRun: (input: { productFeedId: string; feedRunId: string }) => Promise<void>;
}

/** The contract caps the sample at ten; the criteria panel shows exactly that. */
const PREVIEW_SAMPLE_SIZE = 10;

/**
 * Ids are not checked for shape here: a malformed id names no record, so the
 * service answers it exactly as it answers an unknown one — a `404`, before any
 * read (issue #781) — where a params schema would answer `400`.
 */
const idParamsSchema = z.object({ id: z.string() });
const runParamsSchema = z.object({ id: z.string(), runId: z.string() });

/**
 * The issue filters (FR-054). Both are the contract's own enums, so an unknown
 * value is a `400` naming the field rather than a silently ignored parameter
 * that returns the unfiltered list — which reads as "no such problems exist".
 */
const issueQuerySchema = listQuerySchema.extend({
  severity: z.enum(['skip', 'warning']).optional(),
  reason: feedRunIssueReasonSchema.optional(),
});

/** The duplicate body: the contract's schema, with the slug pattern enforced. */
const duplicateFeedBodySchema = duplicateProductFeedRequestSchema.extend({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'invalid_slug')
    .max(160),
});

/**
 * A product name for the preview sample. The sample exists so an operator can
 * recognise what a rule selected; an admin preview has no buyer scope, so it is
 * the Global name (feature 174, FR-031), and the SKU the last resort because it
 * always identifies the row.
 */
function sampleProductLabel(name: string, sku: string): string {
  return name.trim() || sku;
}

// Re-exported for `routes.public.ts`, which has imported it from here since
// feature 067. The mapping itself moved to `services/artefact-filename.ts` when
// delivery arrived: the name a partner's directory receives and the name a
// browser downloads have to be the same string.
export { extensionFor } from './services/artefact-filename.js';

/**
 * Shared by the taxonomy routes so one shape of validation error is produced.
 * A schedule that can never run is the one refusal with its own code (issue
 * #3271): its sentence names the field that is wrong, in the reader's language.
 */
export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join('.') || 'body';
    const scheduleProblem = scheduleProblemOfIssue(issue);
    if (scheduleProblem !== null) throw scheduleInvalidError(scheduleProblem, path);
    throw new HttpError(
      400,
      ERROR_CODES.VALIDATION_FAILED,
      `${path}: ${issue?.message ?? 'invalid'}`,
      { field: path },
    );
  }
  return parsed.data;
}

const parse = parseOrThrow;

/**
 * The PATCH body of a feed. A schedule that can never run is refused (issue
 * #3271) — except the one the feed already holds, sent back unchanged: a
 * feed saved before the rule keeps it until somebody changes it, and a client
 * that writes back what it read is not writing a schedule. Only then is the
 * stored row read, and the body parsed again with the schedule as read.
 */
async function parseFeedUpdate(
  raw: unknown,
  stored: () => Promise<{ scheduleCron?: string | null; scheduleTimezone?: string | null }>,
): Promise<z.infer<typeof updateProductFeedRequestSchema>> {
  try {
    return parse(updateProductFeedRequestSchema, raw);
  } catch (error) {
    if (!(error instanceof HttpError) || error.code !== ERROR_CODES.PRODUCT_FEED_SCHEDULE_INVALID) throw error;
    const sent = (raw as { schedule?: { cron?: unknown; timezone?: unknown } | null } | null)?.schedule;
    const feed = await stored();
    const unchanged =
      typeof sent?.cron === 'string' &&
      sent.cron.trim() === feed.scheduleCron &&
      sent.timezone === feed.scheduleTimezone;
    if (!unchanged) throw error;
    return parse(updateProductFeedRequestSchema.extend({ schedule: feedScheduleSchema.optional() }), raw);
  }
}

export async function registerProductFeedsAdminRoutes(
  app: FastifyInstance,
  deps: ProductFeedsAdminRoutesDeps,
): Promise<void> {
  const read = { preHandler: deps.requireAdmin(PRODUCT_FEEDS_READ_PERMISSION) };
  const write = { preHandler: deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION) };

  // ---------------------------------------------------------------------------
  // Draft evaluation — the criteria match count (FR-028)
  //
  // Draft-shaped by construction: a channel and a rule, never a feed id, so the
  // count works on `/product-feeds/new` where no feed exists yet. It reads the
  // catalogue, so it needs `catalog:read` **in addition to**
  // `product_feeds:read` — an operator who cannot see products must not be able
  // to enumerate them a criterion at a time. Side-effect-free: no run, no
  // issue, no artefact, no Command, and deliberately no `withSystemScope`.
  // ---------------------------------------------------------------------------

  app.post(
    '/api/v1/admin/feed-previews/selection',
    { preHandler: [deps.requireAdmin(PRODUCT_FEEDS_READ_PERMISSION), deps.requireAdmin('catalog:read')] },
    async (request, reply) => {
      // Spec 202 FR-106 — first, before the body and any read: a failure is a 5xx (TM-22).
      const narrower = await deps.viewer.narrowerFor(request);
      const body = parse(productSelectionPreviewRequestSchema, request.body ?? {});
      const channel = await deps
        .emFactory()
        .findOne(SalesChannel, { id: body.salesChannelId });
      if (!channel || !channel.active) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sales channel not found.');
      }
      const scope = {
        salesChannelId: channel.id,
        selectionRule: body.selectionRule,
        // A draft has no price list and no chosen currency yet; the channel's
        // default is the only defensible basis for a price criterion, and it is
        // what a feed on this channel will carry unless the operator changes it.
        currencyCode: channel.defaultCurrency,
        priceListId: null,
      };
      try {
        const [matchedCount, sample] = await Promise.all([
          deps.selection.countProductIds(scope, narrower),
          deps.selection.sampleProducts(scope, PREVIEW_SAMPLE_SIZE, narrower),
        ]);
        return reply.send({
          data: {
            matchedCount,
            sample: sample.map((item) => ({
              id: item.id,
              sku: item.sku,
              name: sampleProductLabel(item.name, item.sku),
            })),
          },
        });
      } catch (error) {
        // FR-029 surfaced where it is actionable: the operator is told which
        // criterion is broken while they are still editing it, rather than
        // discovering it as a failed run tomorrow morning.
        if (error instanceof UnknownSelectionFieldError) {
          throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, error.message, {
            field: 'selectionRule',
          });
        }
        if (error instanceof ChannelUnavailableError) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sales channel not found.');
        }
        throw error;
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Feeds
  // ---------------------------------------------------------------------------

  // Spec 202 FR-105 / FR-109 — every feed answer asks the viewer first in the handler, once per
  // request, before the params, the body and any read or write; a failure is a 5xx, never the live
  // link or the counts.
  app.get('/api/v1/admin/product-feeds', read, async (request, reply) => {
    const view = await deps.viewer.feedViewFor(request);
    const query = parse(listQuerySchema, request.query ?? {});
    const rows = await deps.feeds.listRows(query.limit);
    return reply.send({
      data: rows.map((row) => toFeedDto(row, deps.feeds, view.link, view.counts)),
      pagination: { cursor: null, hasMore: false, limit: query.limit },
    });
  });

  // Spec 202 (FR-087, P2, TM-22) — the write permission first (the marked admin guard), then
  // the restricted-visibility refusal, both before the params, the body and the feed are read.
  app.post(
    '/api/v1/admin/product-feeds',
    {
      preHandler: [
        deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION),
        deps.refuseRestricted('product_visibility_restricted_product_feed_create'),
      ],
    },
    async (request, reply) => {
      const view = await deps.viewer.feedViewFor(request);
      const body = parse(createProductFeedRequestSchema, request.body ?? {});
      const created = await deps.feeds.create(body);
      const row = await deps.feeds.row(created.feed.id);
      return reply.status(201).send({
        data: {
          feed: toFeedDto(row, deps.feeds, view.link, view.counts),
          issuedToken: {
            token: created.token.token,
            url: deps.feeds.publicUrlFor(created.feed, created.token.token),
            prefix: created.token.prefix,
            rotatedAt: created.token.rotatedAt.toISOString(),
          },
        },
      });
    },
  );

  app.get('/api/v1/admin/product-feeds/:id', read, async (request, reply) => {
    const view = await deps.viewer.feedViewFor(request);
    const { id } = parse(idParamsSchema, request.params);
    const row = await deps.feeds.row(id);
    return reply.send({ data: toFeedDto(row, deps.feeds, view.link, view.counts) });
  });

  // Issue #414 — the books the settings tab offers to pin the feed to. They
  // name `price_lists`' books, so the caller must be allowed to read those too,
  // as the selection preview asks for `catalog:read`.
  app.get(
    '/api/v1/admin/product-feeds/:id/price-book-options',
    { preHandler: [deps.requireAdmin(PRODUCT_FEEDS_READ_PERMISSION), deps.requireAdmin('price_lists:read')] },
    async (request, reply) => {
      const { id } = parse(idParamsSchema, request.params);
      return reply.send({ data: await deps.feeds.priceBookOptions(id) });
    },
  );

  // Spec 202 D32 (FR-110, TM-22) — the write permission first (the marked admin guard), then the
  // selection refusal: for a restricted administrator whose body changes a selection field, compared
  // with the stored feed, nothing is parsed or written. A rename, a schedule or enabled change and a
  // body re-sending the stored values reach the handler, whose write re-checks the locked row.
  app.patch(
    '/api/v1/admin/product-feeds/:id',
    { preHandler: [deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION), deps.refuseRestrictedSelectionChange] },
    async (request, reply) => {
      // Before the write: a read failure writes nothing.
      const view = await deps.viewer.feedViewFor(request);
      const { id } = parse(idParamsSchema, request.params);
      const body = await parseFeedUpdate(request.body ?? {}, () => deps.feeds.getOrFail(id));
      // D32 (maintainer ruling 2026-12-15) — the authoritative check: for a restricted
      // administrator, `update` re-compares the body with the row it locks inside the write.
      await deps.feeds.update(id, body, { selectionWrite: view.selectionWrite });
      const row = await deps.feeds.row(id);
      return reply.send({ data: toFeedDto(row, deps.feeds, view.link, view.counts) });
    },
  );

  // Spec 202 (FR-087, P2, TM-22) — the write permission first (the marked admin guard), then
  // the restricted-visibility refusal, both before the params, the body and the feed are read.
  app.post(
    '/api/v1/admin/product-feeds/:id/duplicate',
    {
      preHandler: [
        deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION),
        deps.refuseRestricted('product_visibility_restricted_product_feed_duplicate'),
      ],
    },
    async (request, reply) => {
      const view = await deps.viewer.feedViewFor(request);
      const { id } = parse(idParamsSchema, request.params);
      const body = parse(duplicateFeedBodySchema, request.body ?? {});
      const created = await deps.feeds.duplicate(id, body);
      const row = await deps.feeds.row(created.feed.id);
      return reply.status(201).send({
        data: {
          feed: toFeedDto(row, deps.feeds, view.link, view.counts),
          issuedToken: {
            token: created.token.token,
            url: deps.feeds.publicUrlFor(created.feed, created.token.token),
            prefix: created.token.prefix,
            rotatedAt: created.token.rotatedAt.toISOString(),
          },
        },
      });
    },
  );

  app.delete('/api/v1/admin/product-feeds/:id', write, async (request, reply) => {
    const { id } = parse(idParamsSchema, request.params);
    const { tokenHash } = await deps.feeds.delete(id);
    // The link must stop serving now, not at the end of a cache TTL.
    if (tokenHash) await deps.tokenCache.drop(tokenHash);
    return reply.status(204).send();
  });

  // Spec 202 D32 (FR-110, P2, TM-22) — the write permission first (the marked admin guard), then
  // the restricted-visibility refusal, both before the params and the feed are read: the answer is
  // the same whether the feed exists, is disabled or has an unbound template. Scheduled runs do not
  // pass through here and run in the system scope.
  app.post(
    '/api/v1/admin/product-feeds/:id/generate',
    {
      preHandler: [
        deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION),
        deps.refuseRestricted('product_visibility_restricted_product_feed_generate'),
      ],
    },
    async (request, reply) => {
      const { id } = parse(idParamsSchema, request.params);
      const run = await deps.feeds.startManualRun(id);
      // Producer only: the work never runs inside the request (Principle X).
      await deps.enqueueRun({ productFeedId: id, feedRunId: run.id });
      return reply.status(202).send({ data: { runId: run.id, status: 'queued' } });
    },
  );

  // Spec 202 (FR-087, P2, TM-22) — the write permission first (the marked admin guard), then
  // the restricted-visibility refusal, both before the params, the body and the feed are read.
  app.post(
    '/api/v1/admin/product-feeds/:id/token/rotate',
    {
      preHandler: [
        deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION),
        deps.refuseRestricted('product_visibility_restricted_product_feed_token_rotate'),
      ],
    },
    async (request, reply) => {
      const { id } = parse(idParamsSchema, request.params);
      const rotated = await deps.feeds.rotateToken(id);
      if (rotated.previousTokenHash) await deps.tokenCache.drop(rotated.previousTokenHash);
      return reply.send({
        data: {
          token: rotated.token,
          url: deps.feeds.publicUrlFor(rotated.feed, rotated.token),
          prefix: rotated.prefix,
          rotatedAt: rotated.rotatedAt.toISOString(),
        },
      });
    },
  );

  app.post('/api/v1/admin/product-feeds/:id/token/revoke', write, async (request, reply) => {
    // Before the write: a read failure revokes nothing.
    const view = await deps.viewer.feedViewFor(request);
    const { id } = parse(idParamsSchema, request.params);
    const revoked = await deps.feeds.revokeToken(id);
    if (revoked.previousTokenHash) await deps.tokenCache.drop(revoked.previousTokenHash);
    const row = await deps.feeds.row(id);
    return reply.send({ data: toFeedDto(row, deps.feeds, view.link, view.counts) });
  });

  // ---------------------------------------------------------------------------
  // Runs and the published artefact
  // ---------------------------------------------------------------------------

  // Spec 202 FR-109 (D31) — the run reads ask whether the caller may see the recorded counts, first
  // in the handler; a failure is a 5xx, never the counts.
  app.get('/api/v1/admin/product-feeds/:id/runs', read, async (request, reply) => {
    const counts = await deps.viewer.countsViewFor(request);
    const { id } = parse(idParamsSchema, request.params);
    const query = parse(listQuerySchema, request.query ?? {});
    const em = deps.emFactory();
    const feed = await deps.feeds.getOrFail(id);
    const runs = await em.find(
      FeedRun,
      { productFeedId: id },
      { orderBy: { createdAt: 'desc' }, limit: query.limit },
    );
    const artefacts = await em.find(FeedArtefact, { productFeedId: id });
    return reply.send({
      data: runs.map((run) =>
        toRunDto(run, artefacts.find((a) => a.id === run.artefactId) ?? null, feed, counts),
      ),
      pagination: { cursor: null, hasMore: false, limit: query.limit },
    });
  });

  app.get('/api/v1/admin/product-feeds/:id/runs/:runId', read, async (request, reply) => {
    const counts = await deps.viewer.countsViewFor(request);
    const { id, runId } = parse(runParamsSchema, request.params);
    const em = deps.emFactory();
    if (!isUuidShape(runId) || !isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Feed run not found.');
    const run = await em.findOne(FeedRun, { id: runId, productFeedId: id });
    if (!run) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Feed run not found.');
    const artefact = run.artefactId
      ? await em.findOne(FeedArtefact, { id: run.artefactId })
      : null;
    const feed = await deps.feeds.getOrFail(id);
    return reply.send({
      data: { ...toRunDto(run, artefact, feed, counts), templateSnapshot: run.templateSnapshot ?? null },
    });
  });

  // ---------------------------------------------------------------------------
  // Per-item diagnostics (FR-054)
  //
  // The list is `:read` — a read-only operator has to be able to answer "why
  // were 61 products left out" without being handed the priced catalogue. The
  // export is `:write`, because a CSV of every SKU in the selection is the same
  // disclosure as the artefact by another route.
  //
  // Spec 202 FR-107 (D30) — both are narrowed for an administrator whose product
  // visibility is restricted: the rows of products they cannot see, or that no
  // longer exist, are left out; feed-level rows stay. The filters and the limit
  // apply to what is left. The run's counts are withheld on the run reads instead (FR-109, D31).
  // ---------------------------------------------------------------------------

  app.get<{ Reply: FeedRunIssueListResponse }>('/api/v1/admin/product-feeds/:id/runs/:runId/issues', read, async (request, reply) => {
    // First, before the params and any read: a failure is a 5xx (TM-22).
    const narrower = await deps.viewer.narrowerFor(request);
    const { id, runId } = parse(runParamsSchema, request.params);
    const query = parse(issueQuerySchema, request.query ?? {});
    const em = deps.emFactory();
    await requireRun(em, id, runId);
    const where = {
      feedRunId: runId,
      ...(query.severity ? { severity: query.severity } : {}),
      ...(query.reason ? { reason: query.reason } : {}),
    };
    const orderBy = { reason: 'asc', createdAt: 'asc', id: 'asc' } as const;
    // Unnarrowed: today's single statement, byte for byte (SC-003).
    const issues =
      narrower === null
        ? await em.find(FeedRunIssue, where, { orderBy, limit: query.limit })
        : await collectVisibleIssues<FeedRunIssue>({
            fetchPage: (offset, limit) => em.find(FeedRunIssue, where, { orderBy, limit, offset }),
            keep: (page) => keepVisibleIssues(page, narrower, deps.catalogProducts),
            limit: query.limit,
            pageSize: RUN_ISSUE_WALK_PAGE,
          });
    return reply.send({
      data: issues.map(toIssueDto),
      pagination: { cursor: null, hasMore: false, limit: query.limit },
    });
  });

  app.get(
    '/api/v1/admin/product-feeds/:id/runs/:runId/issues/export',
    write,
    async (request, reply) => {
      // First, before the params, any read and every header: a failure here is a 5xx
      // envelope (TM-22). The narrowing reads of each page run after the headers;
      // a failure there aborts the transfer (below), so the file is visibly cut.
      const narrower = await deps.viewer.narrowerFor(request);
      const { id, runId } = parse(runParamsSchema, request.params);
      const em = deps.emFactory();
      const feed = await deps.feeds.getOrFail(id);
      await requireRun(em, id, runId);
      const narrow =
        narrower === null ? null : (page: FeedRunIssue[]) => keepVisibleIssues(page, narrower, deps.catalogProducts);
      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('Cache-Control', 'private, no-store')
        .header(
          'Content-Disposition',
          `attachment; filename="${feed.slug}-run-issues.csv"`,
        );
      // Streamed, and read in keyset pages: the cap bounds what is *recorded*,
      // not what an export may be asked for, and a thousand-row string built in
      // memory here would be the one place this module buffers.
      //
      // Spec 202 T166 — a page read or a narrowing read that fails once the headers
      // are out cannot become an error envelope. It is logged with the run, and the
      // response is destroyed, so the client sees an aborted transfer (no final
      // chunk), never a clean end of a shorter file.
      const csv = abortOnFailure(streamIssueCsv(em, runId, narrow), (error) => {
        request.log.error(
          { err: error, productFeedId: id, feedRunId: runId, narrowed: narrow !== null },
          'product_feeds: the run issue export failed after its headers were sent; the transfer is aborted',
        );
        if (reply.raw.headersSent) reply.raw.destroy();
      });
      return reply.send(Readable.from(csv));
    },
  );

  // ---------------------------------------------------------------------------
  // Artefact downloads (FR-051) — `:write`, because a feed file carries prices
  // ---------------------------------------------------------------------------

  // Spec 202 (FR-087, P2, TM-22) — the write permission first (the marked admin guard), then
  // the restricted-visibility refusal, both before the params, the body and the feed are read.
  app.get(
    '/api/v1/admin/product-feeds/:id/runs/:runId/artefact',
    {
      preHandler: [
        deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION),
        deps.refuseRestricted('product_visibility_restricted_product_feed_download'),
      ],
    },
    async (request, reply) => {
      const { id, runId } = parse(runParamsSchema, request.params);
      const em = deps.emFactory();
      const feed = await deps.feeds.getOrFail(id);
      const run = await requireRun(em, id, runId);
      const artefact = run.artefactId
        ? await em.findOne(FeedArtefact, { id: run.artefactId, productFeedId: id })
        : null;
      if (!artefact) {
        // A skipped, failed or purged run has no file. A plain not-found beats
        // silently streaming the currently published one, which would tell the
        // operator this run produced something it did not.
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This run produced no file.');
      }
      return sendArtefact(reply, feed.slug, artefact);
    },
  );

  // Spec 202 (FR-087, P2, TM-22) — the write permission first (the marked admin guard), then
  // the restricted-visibility refusal, both before the params, the body and the feed are read.
  app.get(
    '/api/v1/admin/product-feeds/:id/artefact',
    {
      preHandler: [
        deps.requireAdmin(PRODUCT_FEEDS_WRITE_PERMISSION),
        deps.refuseRestricted('product_visibility_restricted_product_feed_download'),
      ],
    },
    async (request, reply) => {
      const { id } = parse(idParamsSchema, request.params);
      const feed = await deps.feeds.getOrFail(id);
      const artefact = feed.publishedArtefactId
        ? await deps.emFactory().findOne(FeedArtefact, { id: feed.publishedArtefactId })
        : null;
      if (!artefact) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This feed has no published file yet.');
      }
      return sendArtefact(reply, feed.slug, artefact);
    },
  );

  /** Shared by both download routes so their headers cannot drift apart. */
  async function sendArtefact(
    reply: FastifyReply,
    slug: string,
    artefact: FeedArtefact,
  ): Promise<FastifyReply> {
    const stream = await deps.artefactStore.open({
      backend: artefact.storageBackend as ArtefactStorageBackend,
      locator: artefact.storageLocator,
    });
    reply
      .header('Content-Type', artefact.contentType)
      .header('Content-Length', String(artefact.byteSize))
      .header('Cache-Control', 'private, no-store')
      .header(
        'Content-Disposition',
        `attachment; filename="${artefactFilename(slug, artefact.contentType)}"`,
      );
    return reply.send(stream);
  }
}

/** 404s a run id that is not this feed's, rather than leaking its existence. */
async function requireRun(em: EntityManager, feedId: string, runId: string): Promise<FeedRun> {
  if (!isUuidShape(runId) || !isUuidShape(feedId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Feed run not found.');
  const run = await em.findOne(FeedRun, { id: runId, productFeedId: feedId });
  if (!run) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Feed run not found.');
  return run;
}

/** The published `feedRunIssueSchema` (issue #599). */
function toIssueDto(issue: FeedRunIssue): FeedRunIssueView {
  return {
    id: issue.id,
    severity: issue.severity,
    reason: issue.reason,
    productId: issue.productId ?? null,
    variantId: issue.variantId ?? null,
    sku: issue.sku ?? null,
    outputName: issue.outputName ?? null,
    detail: issue.detail ?? null,
  };
}

const ISSUE_EXPORT_PAGE = 500;

/**
 * Passes `source` through; a failure is handed to `onFailure` first and then rethrown, so the
 * stream errors as it did and the caller decides what the client sees.
 */
export async function* abortOnFailure<T>(source: AsyncGenerator<T>, onFailure: (error: unknown) => void): AsyncGenerator<T> {
  try {
    yield* source;
  } catch (error) {
    onFailure(error);
    throw error;
  }
}

/**
 * The full recorded issue list as CSV, one keyset page at a time, each cell through the
 * shared `csvCell` so a spreadsheet never reads an SKU or a detail as a formula.
 *
 * `em.clear()` per page for the same reason the generation pipeline does it:
 * without it MikroORM's identity map turns a streamed export into an in-memory
 * one at exactly the size where it matters.
 *
 * Spec 202 FR-107 — `narrow` (required; `null` narrows nothing) keeps the rows of
 * each keyset page the acting administrator may see. The cursor and the end of
 * the export follow the rows read, so a page it empties does not end the export.
 */
export async function* streamIssueCsv(
  em: EntityManager,
  runId: string,
  narrow: ((page: FeedRunIssue[]) => Promise<FeedRunIssue[]>) | null,
): AsyncGenerator<string> {
  yield csvDownload('severity,reason,sku,productId,variantId,outputName,detail\n');
  let cursor: string | null = null;
  for (;;) {
    const page: FeedRunIssue[] = await em.find(
      FeedRunIssue,
      { feedRunId: runId, ...(cursor ? { id: { $gt: cursor } } : {}) },
      { orderBy: { id: 'asc' }, limit: ISSUE_EXPORT_PAGE },
    );
    if (page.length === 0) return;
    const rows = narrow === null ? page : await narrow(page);
    for (const issue of rows) {
      yield [
        csvCell(issue.severity),
        csvCell(issue.reason),
        csvCell(issue.sku),
        csvCell(issue.productId),
        csvCell(issue.variantId),
        csvCell(issue.outputName),
        csvCell(issue.detail),
      ].join(',');
      yield '\n';
    }
    cursor = page[page.length - 1]!.id;
    em.clear();
    if (page.length < ISSUE_EXPORT_PAGE) return;
  }
}
