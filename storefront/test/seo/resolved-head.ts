import Module, { createRequire } from 'node:module';
import type { Metadata } from 'next';
import { tForLocale } from '../../lib/i18n/messages';

type ResolvedUrl = { url: URL | string } | URL | string | null | undefined;

type Accumulate = (route: string, items: unknown, pathname: Promise<string>, context: unknown) => Promise<{
  description: string | null;
  openGraph: { description?: string; url?: URL | string | null } | null;
  twitter: { description?: string | null } | null;
  alternates: { canonical?: ResolvedUrl; languages?: Record<string, ResolvedUrl[] | null> | null } | null;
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

function urlText(value: ResolvedUrl): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || value instanceof URL) return value.toString();
  return value.url.toString();
}

/**
 * The absolute addresses a page declares, as Next resolves them against the root layout's
 * `metadataBase`: the canonical, every `hreflang` alternate and `og:url`.
 */
export async function resolvedAddresses(
  page: Metadata,
  metadataBase: URL,
): Promise<{ canonical: string | null; languages: Record<string, string>; ogUrl: string | null }> {
  const layout: Metadata = { metadataBase };
  const head = await nextAccumulateMetadata()('/', [[layout, null], [page, null]], Promise.resolve('/'), {
    trailingSlash: false,
    isStaticMetadataRouteFile: false,
  });
  const languages: Record<string, string> = {};
  for (const [language, entries] of Object.entries(head.alternates?.languages ?? {})) {
    const first = entries?.[0];
    const text = urlText(first);
    if (text !== null) languages[language] = text;
  }
  return {
    canonical: urlText(head.alternates?.canonical),
    languages,
    ogUrl: urlText(head.openGraph?.url ?? null),
  };
}
