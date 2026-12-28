import type { ReactNode } from 'react';
import { PAGE_LANGUAGE_PATHS_ATTRIBUTE } from '../lib/i18n/page-language-paths-attribute';
import type { PageLanguagePaths } from '../lib/i18n/page-languages';

/**
 * Where this page lives in each language (`pageLanguagePaths`, whose reads the header shares), for
 * the header's language switcher after a navigation inside the shop: the header is not rendered
 * again then, and the head's `hreflang` links do not tell a page in one language from a page whose
 * languages are not known (issue #3040). On every page that may be missing in a language.
 */
export function PageLanguagePathsMarker({ paths }: { paths: PageLanguagePaths }): ReactNode {
  if (Object.keys(paths).length === 0) return null;
  return <span hidden {...{ [PAGE_LANGUAGE_PATHS_ATTRIBUTE]: JSON.stringify(paths) }} />;
}
