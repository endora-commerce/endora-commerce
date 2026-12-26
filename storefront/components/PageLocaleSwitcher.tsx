import type { ReactNode } from 'react';
import { pageHasOwnPages, pageLanguagePaths } from '../lib/i18n/page-languages';
import { LocaleSwitcher } from './HeaderPreferenceSwitchers';

/**
 * The language switcher with the page's own address in every language already in the HTML the
 * server sends (issue #2880), so a visitor without JavaScript, or one who clicks before it has
 * loaded, goes straight there instead of through a redirect.
 */
export async function PageLocaleSwitcher(labels: { label: string; homeLabel: string }): Promise<ReactNode> {
  const [paths, ownPages] = await Promise.all([pageLanguagePaths(), pageHasOwnPages()]);
  return <LocaleSwitcher {...labels} paths={paths} ownPages={ownPages} />;
}
