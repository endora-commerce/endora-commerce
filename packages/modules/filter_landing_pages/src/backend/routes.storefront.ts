import type { FastifyInstance } from 'fastify';
import { ERROR_CODES, isUuidShape, resolveScopeLanguage } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { currentSalesChannel } from '@endora-commerce/platform/kernel';
import type { LandingPageIndex } from './services/landing-page-index.js';

export interface FilterLandingPageStorefrontRoutesDeps {
  readonly index: Pick<LandingPageIndex, 'categoryLandingPages' | 'resolve'>;
}

const BASE = '/api/v1/storefront/filter-landing-pages';

/**
 * The cache discriminators the reference storefront names in the address (its Data Cache keys a
 * fetch by URL): `channel` must be the request's channel, `language` is the requested tag
 * `resolveScopeLanguage` reads. Neither decides anything the request does not.
 */
const DISCRIMINATOR_MAX_LENGTH = 200;

type Query = Record<string, unknown>;
type RequestChannel = NonNullable<ReturnType<typeof currentSalesChannel>>;

function validationFailed(path: string, issue: string): HttpError {
  return new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `${path}: ${issue}.`, [{ path, issue }]);
}

/** One query parameter: absent, or a single non-empty string of at most `max` characters. */
function optionalParameter(query: Query, name: string, max: number): string | undefined {
  const value = query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0) throw validationFailed(name, 'must be one non-empty value');
  if (value.length > max) throw validationFailed(name, `must be at most ${max} characters`);
  return value;
}

function requiredParameter(query: Query, name: string, max: number): string {
  const value = optionalParameter(query, name, max);
  if (value === undefined) throw validationFailed(name, 'is required');
  return value;
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.FILTER_LANDING_PAGE_NOT_FOUND, 'This landing page does not exist.');
}

/**
 * The request's channel, which every answer is scoped to (Principle XII, FR-051): unresolved ⇒ no
 * landing page at all; a `channel` parameter naming another channel ⇒ `400`.
 */
function requestChannel(channelParam: string | undefined): RequestChannel {
  const channel = currentSalesChannel();
  if (channel === null) throw notFound();
  if (channelParam !== undefined && channelParam.toLowerCase() !== channel.code.toLowerCase()) {
    throw validationFailed('channel', 'must be the sales channel the request resolved to');
  }
  return channel;
}

/**
 * The storefront reads of `specs/218-filter-landing-pages/contracts/storefront-api.md` §2 – §3,
 * answered from the per-channel index. Registered through `ctx.routes`, so with the module off each
 * answers `503 MODULE_DISABLED`, which the reference storefront reads as "no landing pages". They
 * hold nothing personal, so a shared cache may keep them per (channel, language); the storefront's
 * copies are dropped by tag after every change (`filterLandingPagesRevalidator`).
 */
export async function registerFilterLandingPageStorefrontRoutes(app: FastifyInstance, deps: FilterLandingPageStorefrontRoutesDeps): Promise<void> {
  const { index } = deps;

  /** §2 — the category's servable landing pages in L. An unknown or unreachable category is an empty list. */
  app.get<{ Params: { categoryId: string } }>(`${BASE}/categories/:categoryId`, async (request) => {
    const query = (request.query ?? {}) as Query;
    const channel = requestChannel(optionalParameter(query, 'channel', DISCRIMINATOR_MAX_LENGTH));
    const language = optionalParameter(query, 'language', DISCRIMINATOR_MAX_LENGTH);
    const { categoryId } = request.params;
    const languageCode = resolveScopeLanguage(channel, language);
    // A malformed id names no category: it answers as an unknown one does (issue #781).
    if (!isUuidShape(categoryId)) return { data: { categoryId, languageCode, landingPages: [] } };
    return { data: await index.categoryLandingPages(channel.id, categoryId, languageCode) };
  });

  /** §3 — what `/c/<key>/<slug>` is at L: the landing page, a redirect, or `404`. */
  app.get(`${BASE}/resolve`, async (request) => {
    const query = (request.query ?? {}) as Query;
    const channel = requestChannel(optionalParameter(query, 'channel', DISCRIMINATOR_MAX_LENGTH));
    const language = optionalParameter(query, 'language', DISCRIMINATOR_MAX_LENGTH);
    const categoryId = requiredParameter(query, 'categoryId', DISCRIMINATOR_MAX_LENGTH);
    // Any length: one over 160 code points is "not found", decided before anything is read.
    const slug = requiredParameter(query, 'slug', Number.MAX_SAFE_INTEGER);
    // A malformed id names no category, so no landing page.
    if (!isUuidShape(categoryId)) throw notFound();
    const languageCode = resolveScopeLanguage(channel, language);
    const answer = await index.resolve(channel.id, categoryId, slug, languageCode);
    if (answer === null) throw notFound();
    return { data: answer };
  });
}
