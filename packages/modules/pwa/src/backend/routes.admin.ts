// `@fastify/multipart` is registered **here**, by this module, for the one
// route that reads an upload — see the icon route below. Nothing else does it
// for us: every other module that parses multipart registers the parser inside
// its own encapsulated context, deliberately, so none of them reaches these
// routes. The import also carries the declaration-merging augmentation that
// puts `request.isMultipart()` and `request.file()` on `FastifyRequest`.
import multipart from '@fastify/multipart';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PWA_PERMISSIONS,
  PWA_SETTING_CODES,
  CreatePushMessageRequestSchema,
  isUuidShape,
  organizationCompanyTaxId,
  ruleTargetLookupQuerySchema,
  UpdatePwaConfigRequestSchema,
} from '@endora-commerce/contracts';
import type {
  CustomerAccountReadPort,
  CustomerGroupReadPort,
  OrganizationDetailsPort,
} from '@endora-commerce/contracts';
import { SalesChannel, SettingValue } from '@endora-commerce/platform/kernel';
import { organizationsInReach, reachedAmong } from './services/organizations-in-reach.js';
import type { PwaConfigResolver } from './services/pwa-config-resolver.js';
import { PwaIconInvalid, type PwaIconService } from './services/pwa-icon-service.js';
import type { PushSubscriptionService } from './services/push-subscription-service.js';
import type { PushMessageService } from './services/push-message-service.js';
import { generateVAPIDKeys } from './services/providers/web-push.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

export interface AdminAuditContext {
  actorAdminUserId: string | null;
}

/** Write port over SettingsAdminService (global vs per-channel value writes). */
export interface SettingsWritePort {
  setValueForAllChannels(
    code: string,
    rawValue: unknown,
    expectedVersion: string | null,
    actor: AdminAuditContext,
  ): Promise<unknown>;
  setValueForSubset(
    code: string,
    channelCodes: string[],
    rawValue: unknown,
    expectedVersion: string | null,
    actor: AdminAuditContext,
  ): Promise<unknown>;
  /** Remove per-channel override rows so the channel inherits the global value. */
  resetValues(
    code: string,
    channelCodes: string[] | undefined,
    actor: AdminAuditContext,
  ): Promise<unknown>;
}

const StringSchema = z.string();
const BoolSchema = z.boolean();

/**
 * The largest icon source the upload route will read, in bytes.
 *
 * This is a memory bound and not a product rule: the route buffers the whole
 * file before `PwaIconService.ingest` decides anything about it, so without a
 * ceiling an authenticated caller chooses how much this process allocates. What
 * an icon may *be* — PNG or WebP, square, at least 512 pixels — is the service's
 * to say. A 512×512 PNG is tens of kilobytes and a generous 2048×2048 master a
 * couple of megabytes, so 5 MB refuses nothing an operator would upload on
 * purpose.
 */
export const PWA_ICON_MAX_BYTES = 5 * 1024 * 1024;

export interface PwaAdminRoutesDeps {
  requireAdmin: RequireAdminFactory;
  emFactory: () => EntityManager;
  configResolver: PwaConfigResolver;
  iconService: PwaIconService;
  subscriptionService: PushSubscriptionService;
  messageService: PushMessageService;
  settingsWrite: SettingsWritePort;
  /**
   * The three Rule Builder pickers' rows, asked of the modules that own them
   * (feature 075, Phase C). Each is gated at its owner's registration seam, so
   * a picker over a switched-off module answers 503 `MODULE_DISABLED` instead
   * of listing targets the operator can no longer reach.
   */
  customerAccounts: CustomerAccountReadPort;
  organizationDetails: OrganizationDetailsPort;
  customerGroups: CustomerGroupReadPort;
  settingsRead: {
    get<T>(code: string, channelId: string | null, schema: z.ZodType<T>): Promise<T>;
  };
  /** Map a channel id to its code (subset writes are keyed by code). */
  channelCodeForId: (channelId: string) => Promise<string | null>;
  resolveAuditContext: (request: FastifyRequest) => AdminAuditContext;
}

export async function registerPwaAdminRoutes(
  app: FastifyInstance,
  deps: PwaAdminRoutesDeps,
): Promise<void> {
  const readGate = deps.requireAdmin(PWA_PERMISSIONS.READ);
  const writeGate = deps.requireAdmin(PWA_PERMISSIONS.WRITE);
  const sendGate = deps.requireAdmin(PWA_PERMISSIONS.SEND_PUSH);

  const safeGet = async (
    code: string,
    channelId: string | null,
    fallback = '',
  ): Promise<string> => {
    try {
      return await deps.settingsRead.get(code, channelId, StringSchema);
    } catch {
      return fallback;
    }
  };
  const safeBool = async (
    code: string,
    channelId: string | null,
    fallback = false,
  ): Promise<boolean> => {
    try {
      return await deps.settingsRead.get(code, channelId, BoolSchema);
    } catch {
      return fallback;
    }
  };

  /** The channels that carry a value of their own for any PWA setting — what *Reset to global* drops. */
  const channelsWithOwnValues = async (): Promise<string[]> => {
    const rows = await deps
      .emFactory()
      .find(SettingValue, { setting: { code: { $in: Object.values(PWA_SETTING_CODES) } } }, { fields: ['salesChannel'] });
    return [...new Set(rows.map((row) => row.salesChannel.id))].sort();
  };

  // GET /admin/pwa/config — effective config + secret isSet flags.
  app.get<{ Querystring: { salesChannelId?: string } }>(
    '/api/v1/admin/pwa/config',
    { preHandler: readGate },
    async (request, reply) => {
      // The global scope is the settings store's platform-wide tier, never a channel: *Save*
      // writes what this answers for all channels (issue #3849).
      const channelId = request.query.salesChannelId ?? null;
      const [appName, shortName, themeColor, backgroundColor, displayMode, iconAssetId, vapidPublicKey, vapidPrivate, fcm] =
        await Promise.all([
          safeGet(PWA_SETTING_CODES.APP_NAME, channelId, 'B2B Platform'),
          safeGet(PWA_SETTING_CODES.SHORT_NAME, channelId, 'B2B'),
          safeGet(PWA_SETTING_CODES.THEME_COLOR, channelId, '#1d4ed8'),
          safeGet(PWA_SETTING_CODES.BACKGROUND_COLOR, channelId, '#fafafa'),
          safeGet(PWA_SETTING_CODES.DISPLAY_MODE, channelId, 'standalone'),
          safeGet(PWA_SETTING_CODES.ICON_ASSET_ID, channelId, ''),
          safeGet(PWA_SETTING_CODES.VAPID_PUBLIC_KEY, channelId, ''),
          safeGet(PWA_SETTING_CODES.VAPID_PRIVATE_KEY, channelId, ''),
          safeGet(PWA_SETTING_CODES.FCM_SERVICE_ACCOUNT, channelId, ''),
        ]);
      const [cachingEnabled, pushEnabled, orderStatusPushEnabled, quoteStatusPushEnabled] =
        await Promise.all([
          safeBool(PWA_SETTING_CODES.CACHING_ENABLED, channelId),
          safeBool(PWA_SETTING_CODES.PUSH_ENABLED, channelId),
          // `specs/149-pwa-order-status-push/` — the two category switches,
          // shipped on (FR-002), so an unreadable value reads as the default.
          safeBool(PWA_SETTING_CODES.PUSH_ORDER_STATUS_ENABLED, channelId, true),
          safeBool(PWA_SETTING_CODES.PUSH_QUOTE_STATUS_ENABLED, channelId, true),
        ]);
      return reply.send({
        salesChannelId: channelId,
        channelsWithOwnValues: await channelsWithOwnValues(),
        appName,
        shortName,
        themeColor,
        backgroundColor,
        displayMode,
        iconAssetId,
        cachingEnabled,
        pushEnabled,
        vapidPublicKey,
        vapidPrivateKeyIsSet: vapidPrivate.length > 0,
        fcmServiceAccountIsSet: fcm.length > 0,
        orderStatusPushEnabled,
        quoteStatusPushEnabled,
      });
    },
  );

  // PUT /admin/pwa/config — write a subset of settings for global or a channel.
  app.put('/api/v1/admin/pwa/config', { preHandler: writeGate }, async (request, reply) => {
    const body = UpdatePwaConfigRequestSchema.parse(request.body);
    const actor = deps.resolveAuditContext(request);
    const salesChannelId = body.salesChannelId ?? null;

    const writes: Array<{ code: string; value: unknown }> = [];
    if (body.appName !== undefined) writes.push({ code: PWA_SETTING_CODES.APP_NAME, value: body.appName });
    if (body.shortName !== undefined) writes.push({ code: PWA_SETTING_CODES.SHORT_NAME, value: body.shortName });
    if (body.themeColor !== undefined) writes.push({ code: PWA_SETTING_CODES.THEME_COLOR, value: body.themeColor });
    if (body.backgroundColor !== undefined) writes.push({ code: PWA_SETTING_CODES.BACKGROUND_COLOR, value: body.backgroundColor });
    if (body.displayMode !== undefined) writes.push({ code: PWA_SETTING_CODES.DISPLAY_MODE, value: body.displayMode });
    if (body.cachingEnabled !== undefined) writes.push({ code: PWA_SETTING_CODES.CACHING_ENABLED, value: body.cachingEnabled });
    if (body.pushEnabled !== undefined) writes.push({ code: PWA_SETTING_CODES.PUSH_ENABLED, value: body.pushEnabled });
    if (body.vapidPublicKey !== undefined) writes.push({ code: PWA_SETTING_CODES.VAPID_PUBLIC_KEY, value: body.vapidPublicKey });
    if (body.vapidPrivateKey !== undefined) writes.push({ code: PWA_SETTING_CODES.VAPID_PRIVATE_KEY, value: body.vapidPrivateKey });
    if (body.fcmServiceAccount !== undefined) writes.push({ code: PWA_SETTING_CODES.FCM_SERVICE_ACCOUNT, value: body.fcmServiceAccount });
    if (body.orderStatusPushEnabled !== undefined) writes.push({ code: PWA_SETTING_CODES.PUSH_ORDER_STATUS_ENABLED, value: body.orderStatusPushEnabled });
    if (body.quoteStatusPushEnabled !== undefined) writes.push({ code: PWA_SETTING_CODES.PUSH_QUOTE_STATUS_ENABLED, value: body.quoteStatusPushEnabled });

    const channelCode = salesChannelId ? await deps.channelCodeForId(salesChannelId) : null;
    for (const w of writes) {
      if (channelCode) {
        await deps.settingsWrite.setValueForSubset(w.code, [channelCode], w.value, null, actor);
      } else {
        await deps.settingsWrite.setValueForAllChannels(w.code, w.value, null, actor);
      }
    }
    return reply.send({ updated: writes.length });
  });

  // POST /admin/pwa/config/reset — drop a channel's per-channel overrides so it
  // inherits the global PWA config again. Only meaningful for a concrete channel.
  app.post('/api/v1/admin/pwa/config/reset', { preHandler: writeGate }, async (request, reply) => {
    const body = z.object({ salesChannelId: z.string().uuid() }).parse(request.body);
    const channelCode = await deps.channelCodeForId(body.salesChannelId);
    if (!channelCode) {
      return reply.code(400).send({
        error: { code: 'PWA_CHANNEL_UNKNOWN', message: 'Unknown sales channel.' },
      });
    }
    const actor = deps.resolveAuditContext(request);
    const codes = Object.values(PWA_SETTING_CODES);
    for (const code of codes) {
      await deps.settingsWrite.resetValues(code, [channelCode], actor);
    }
    return reply.send({ reset: codes.length });
  });

  // POST /admin/pwa/vapid/generate — generate + persist a VAPID key pair.
  app.post('/api/v1/admin/pwa/vapid/generate', { preHandler: writeGate }, async (request, reply) => {
    const actor = deps.resolveAuditContext(request);
    const keys = generateVAPIDKeys();
    await deps.settingsWrite.setValueForAllChannels(PWA_SETTING_CODES.VAPID_PUBLIC_KEY, keys.publicKey, null, actor);
    await deps.settingsWrite.setValueForAllChannels(PWA_SETTING_CODES.VAPID_PRIVATE_KEY, keys.privateKey, null, actor);
    return reply.send({ publicKey: keys.publicKey });
  });

  // POST /admin/pwa/icon — multipart source upload + sharp rendition derivation.
  //
  // In a child context of its own, with the multipart parser registered inside
  // it: this is the only route of the module that takes an upload, so the
  // parser and its limits reach nothing else. Without a parser Fastify refuses
  // a `multipart/form-data` body before the handler runs — which, for a route
  // whose handler accepts nothing *but* that body, left it with no request it
  // could answer.
  await app.register(async (upload) => {
    await upload.register(multipart, {
      limits: { files: 1, fields: 10, fileSize: PWA_ICON_MAX_BYTES },
    });

    upload.post<{ Querystring: { salesChannelId?: string } }>(
      '/api/v1/admin/pwa/icon',
      { preHandler: writeGate },
      async (request, reply) => {
        if (!request.isMultipart()) {
          return reply.code(400).send({ error: { code: 'PWA_ICON_INVALID', message: 'Upload requires multipart/form-data with a `file` part.' } });
        }
        const file = await request.file();
        if (!file) {
          return reply.code(400).send({ error: { code: 'PWA_ICON_INVALID', message: 'Missing `file` part.' } });
        }
        let buffer: Buffer;
        try {
          buffer = await file.toBuffer();
        } catch (err) {
          // The parser's own refusal of a file over `limits.fileSize`. It is a
          // fact about the upload, so it is answered in this route's refusal
          // vocabulary rather than left to fall through as a server fault.
          if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
            return reply.code(400).send({
              error: {
                code: 'PWA_ICON_INVALID',
                message: `The icon file must not be larger than ${PWA_ICON_MAX_BYTES / (1024 * 1024)} MB.`,
              },
            });
          }
          throw err;
        }
        const salesChannelId = request.query.salesChannelId ?? null;
        try {
          const result = await deps.iconService.ingest({
            salesChannelId,
            declaredMime: file.mimetype,
            buffer,
          });
          // Record the source asset id on the channel/global config.
          const actor = deps.resolveAuditContext(request);
          const channelCode = salesChannelId ? await deps.channelCodeForId(salesChannelId) : null;
          if (channelCode) {
            await deps.settingsWrite.setValueForSubset(PWA_SETTING_CODES.ICON_ASSET_ID, [channelCode], result.sourceAssetId, null, actor);
          } else {
            await deps.settingsWrite.setValueForAllChannels(PWA_SETTING_CODES.ICON_ASSET_ID, result.sourceAssetId, null, actor);
          }
          return reply.code(201).send(result);
        } catch (err) {
          if (err instanceof PwaIconInvalid) {
            return reply.code(400).send({ error: { code: err.code, message: err.message } });
          }
          throw err;
        }
      },
    );
  });

  // GET /admin/pwa/subscriptions — subscriber counts for a channel, or for all of them.
  app.get<{ Querystring: { salesChannelId?: string } }>(
    '/api/v1/admin/pwa/subscriptions',
    { preHandler: readGate },
    async (request, reply) => {
      const stats = await deps.subscriptionService.stats(request.query.salesChannelId ?? null);
      return reply.send(stats);
    },
  );

  // POST /admin/pwa/messages — admin-initiated send (FR-024).
  app.post('/api/v1/admin/pwa/messages', { preHandler: sendGate }, async (request, reply) => {
    const body = CreatePushMessageRequestSchema.parse(request.body);
    const config = await deps.configResolver.getPublicConfig(body.salesChannelId);
    if (!config.pushEnabled || !config.vapidPublicKey) {
      return reply.code(503).send({ error: { code: 'PWA_PUSH_UNCONFIGURED', message: 'Push is not configured for this channel.' } });
    }
    const actor = deps.resolveAuditContext(request);
    const result = await deps.messageService.createAndEnqueue({
      salesChannelId: body.salesChannelId,
      title: body.title,
      body: body.body,
      url: body.url ?? null,
      iconUrl: body.iconUrl ?? null,
      audience: body.audience,
      trigger: 'admin',
      createdByAdminUserId: actor.actorAdminUserId,
    });
    return reply.code(202).send(result);
  });

  // ---- Audience Rule Builder pickers (targeting criteria) -----------------
  // Lists feeding the admin Rule Builder when composing a targeted send.
  // Gated by the page's base read permission so a read-only viewer can still
  // see the available targets.

  app.get('/api/v1/admin/pwa/rule-targets/sales-channels', { preHandler: readGate }, async () => {
    const em = deps.emFactory();
    const rows = await em.find(SalesChannel, {}, { orderBy: { code: 'asc' } });
    return { data: { items: rows.map((r) => ({ id: r.id, code: r.code, name: r.name })) } };
  });

  app.get('/api/v1/admin/pwa/rule-targets/customer-groups', { preHandler: readGate }, async () => {
    const rows = await deps.customerGroups.listAll();
    return { data: { items: rows.map((r) => ({ id: r.id, code: r.code, name: r.name })) } };
  });

  app.get<{ Querystring: { search?: string; limit?: string; ids?: string } }>(
    '/api/v1/admin/pwa/rule-targets/organizations',
    { preHandler: readGate },
    async (request) => {
      const limit = Math.min(200, Math.max(1, Number(request.query.limit ?? '100')));
      const { search: asked, ids } = ruleTargetLookupQuerySchema.parse(request.query);
      const search = (asked ?? '').trim();
      // `searchByName` matches the diacritic-folded `name_search` column the
      // owner maintains, so "lodz" now finds "Łódź" — the local `$ilike` on
      // `name` never did.
      const rows = ids
        ? await reachedAmong(await deps.organizationDetails.findByIds(ids.filter((id) => isUuidShape(id))))
        : await organizationsInReach((page) => deps.organizationDetails.searchByName(search, page), limit);
      // A personal Organization has no tax ID (`specs/177-tax-id-scope/`), so no hint.
      return { data: { items: rows.map((r) => ({ id: r.id, name: r.name, taxId: organizationCompanyTaxId(r) })) } };
    },
  );

  app.get<{ Querystring: { search?: string; limit?: string; ids?: string } }>(
    '/api/v1/admin/pwa/rule-targets/customers',
    { preHandler: readGate },
    async (request) => {
      const limit = Math.min(200, Math.max(1, Number(request.query.limit ?? '100')));
      const { search = '', ids } = ruleTargetLookupQuerySchema.parse(request.query);
      const rows = ids
        ? await deps.customerAccounts.findByIds(ids.filter((id) => isUuidShape(id)))
        : await deps.customerAccounts.searchByEmail(search.trim(), limit);
      return {
        data: {
          items: rows.map((r) => ({
            id: r.id,
            email: r.email,
            organizationId: r.organizationId ?? null,
          })),
        },
      };
    },
  );
}
