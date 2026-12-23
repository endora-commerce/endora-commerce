/**
 * `/sitemap-<type>-<n>.xml` and `/sitemap-pages.xml` (`specs/217-sitemap-index/`,
 * `contracts/storefront-sitemap-api.md` §5). Reached through the `beforeFiles` rewrite in
 * `next.config.js`, so the files answer at the host root; the bytes are the backend's, streamed
 * and revalidated by `ETag` (`lib/seo/sitemap-proxy.ts`).
 */

import { backendBaseUrl } from '../../../lib/env.mjs';
import { processSitemapDeps, sitemapFileResponse } from '../../../lib/seo/sitemap-proxy';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> {
  const { file } = await params;
  return sitemapFileResponse(request, file, processSitemapDeps(backendBaseUrl));
}
