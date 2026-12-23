import Module, { createRequire } from 'node:module';
import type { Metadata } from 'next';
import { tForLocale } from '../../lib/i18n/messages';

type Accumulate = (route: string, items: unknown, pathname: Promise<string>, context: unknown) => Promise<{
  description: string | null;
  openGraph: { description?: string } | null;
  twitter: { description?: string | null } | null;
}>;

/** Next's resolver imports the marker `server-only`, which only Next's bundler resolves: to its empty file. */
function nextAccumulateMetadata(): Accumulate {
  const require = createRequire(import.meta.url);
  const resolver = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
  const original = resolver._resolveFilename;
  resolver._resolveFilename = (request, ...rest) =>
    original.call(resolver, request === 'server-only' ? require.resolve('next/dist/compiled/server-only/empty') : request, ...rest);
  try {
    return (require('next/dist/lib/metadata/resolve-metadata') as { accumulateMetadata: Accumulate }).accumulateMetadata;
  } finally {
    resolver._resolveFilename = original;
  }
}

/**
 * The descriptions a page serves, as Next itself resolves them: the root layout's metadata, then
 * the page's over it, then the sharing card filled in from the description. What a page's
 * `generateMetadata` returns cannot say this alone — a missing key takes the layout's value.
 */
export async function resolvedDescriptions(
  page: Metadata,
  locale: string,
): Promise<{ description: string | null; openGraph: string | null; twitter: string | null }> {
  const t = tForLocale(locale);
  const layout: Metadata = {
    metadataBase: new URL('https://shop.example.com'),
    title: t('chrome.layout.title'),
    description: t('chrome.layout.description'),
  };
  const head = await nextAccumulateMetadata()('/', [[layout, null], [page, null]], Promise.resolve('/'), {
    trailingSlash: false,
    isStaticMetadataRouteFile: false,
  });
  return {
    description: head.description || null,
    openGraph: head.openGraph?.description || null,
    twitter: head.twitter?.description || null,
  };
}

export const NO_DESCRIPTION = { description: null, openGraph: null, twitter: null };
