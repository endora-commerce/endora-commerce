// The QR code of an asset and its access counts (`specs/225-asset-qr-codes/`): the admin routes,
// and the one route a storefront asks where a scanned code leads.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  assetQrCodeImageQuerySchema,
  checkAssetQrCodeRequestSchema,
  resolveAssetCodeQuerySchema,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { AssetAccessCounter } from './services/asset-access-counter.js';
import type { AssetQrCodeService } from './services/asset-qr-code.service.js';

export interface QrCodeAdminRoutesDeps {
  readonly qrCodes: AssetQrCodeService;
  readonly requireAdmin: RequireAdminFactory;
  /** The by-id guard of `routes.admin.ts`: an asset the caller may not see is not found. */
  readonly requireVisibleAsset: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerAssetQrCodeAdminRoutes(app: FastifyInstance, deps: QrCodeAdminRoutesDeps): void {
  const { qrCodes, requireAdmin, requireVisibleAsset } = deps;

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/assets/:id/qr-code',
    { preHandler: [requireAdmin('assets.read'), requireVisibleAsset] },
    async (req) => ({ data: await qrCodes.state(req.params.id) }),
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/assets/:id/qr-code',
    { preHandler: [requireAdmin('assets.write'), requireVisibleAsset] },
    async (req) => ({ data: await qrCodes.create(req.params.id) }),
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/assets/:id/qr-code/image',
    {
      preHandler: [requireAdmin('assets.read'), requireVisibleAsset],
      config: { request: { query: assetQrCodeImageQuerySchema } },
    },
    async (req, reply) => {
      const image = await qrCodes.image(req.params.id, assetQrCodeImageQuerySchema.parse(req.query));
      return reply
        .header('Content-Type', image.contentType)
        .header('Content-Disposition', `attachment; filename="${image.filename}"`)
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .send(image.body);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/assets/:id/qr-code/check',
    {
      preHandler: [requireAdmin('assets.read'), requireVisibleAsset],
      config: { request: { body: checkAssetQrCodeRequestSchema } },
    },
    async (req) => {
      const { channelId } = checkAssetQrCodeRequestSchema.parse(req.body);
      return { data: { result: await qrCodes.check(req.params.id, channelId) } };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/assets/:id/access-counts',
    { preHandler: [requireAdmin('assets.read'), requireVisibleAsset] },
    async (req) => ({ data: await qrCodes.accessCounts(req.params.id) }),
  );
}

/**
 * `GET /api/v1/storefront/asset-codes/:code` — where a printed code leads now.
 *
 * Open on a channel closed to anonymous visitors: the file is public, and its link opens without
 * signing in too. An answer that leads to a file counts one opening, unless the storefront says
 * `count=0`: that is how it asks when it was itself asked with `HEAD`.
 */
export function registerAssetQrCodeStorefrontRoute(
  app: FastifyInstance,
  deps: { readonly qrCodes: AssetQrCodeService; readonly counter: AssetAccessCounter },
): void {
  app.get<{ Params: { code: string } }>(
    '/api/v1/storefront/asset-codes/:code',
    { config: { salesChannelAccess: 'open', request: { query: resolveAssetCodeQuerySchema } } },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const target = await deps.qrCodes.resolve(req.params.code);
      if (target === null) throw new HttpError(404, ERROR_CODES.ASSET_NOT_FOUND, 'Asset not found.');
      const { count } = resolveAssetCodeQuerySchema.parse(req.query);
      if (req.method === 'GET' && count !== '0') deps.counter.record(target.assetId, 'qr');
      return { data: { url: target.url } };
    },
  );
}
