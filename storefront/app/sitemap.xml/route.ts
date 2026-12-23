/**
 * `/sitemap.xml` — the sales channel's sitemap index (`specs/217-sitemap-index/`,
 * `contracts/storefront-sitemap-api.md` §5): the storefront's pages file, then the files the
 * backend built, on the channel's storefront origin. What is answered, and why, is
 * `lib/seo/sitemap-proxy.ts`.
 *
 * A Route Handler rather than an `app/sitemap.ts` metadata file, for the reason `robots.txt` is
 * one: it has to answer `404` and `503`, which a `MetadataRoute.Sitemap` cannot. `force-dynamic`
 * because the answer is per sales channel and changes with every build.
 */

import { backendBaseUrl } from '../../lib/env.mjs';
import { processSitemapDeps, sitemapIndexResponse } from '../../lib/seo/sitemap-proxy';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return sitemapIndexResponse(request, processSitemapDeps(backendBaseUrl));
}
