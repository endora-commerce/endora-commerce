import { getServerContext } from '../server-context';
import { languageAlternates } from '../i18n/locale-path';
import { blogPrefixIn, readBlogRouting } from './blog-routing';

/**
 * Where a blog view without a key of its own, the index (`view` = `''`) or a tag
 * (`/tag/<code>`), lives in each language of the channel: the same view under the blog
 * prefix of each language. An entry's alternates come from the backend with the entry;
 * these views have none in their payload, and one path with the language prefix swapped
 * is an address that redirects wherever the languages' blog prefixes differ.
 *
 * Read from the per-process routing the middleware already holds. `null` when the
 * channel's languages or its blog routing are not known.
 */
export async function blogViewAlternates(view: string): Promise<Record<string, string> | null> {
  const { ctx, urlState } = await getServerContext();
  if (!urlState || urlState.languages.length === 0) return null;
  const routing = await readBlogRouting(ctx.salesChannelCode);
  if (routing === null) return null;
  return languageAlternates((languageCode) => `/${blogPrefixIn(routing, languageCode)}${view}`, urlState);
}
