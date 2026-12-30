import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { PageNotice } from '../../components/PageNotice';
import { tForLocale } from '../../lib/i18n/messages';
import { LANGUAGE_PREFIX_REQUEST_HEADER } from '../../lib/i18n/locale-path';
import { rewrittenPageLocale } from '../../lib/i18n/rewritten-page-locale';
import { GONE_REQUEST_HEADER } from '../../lib/redirects/internal-headers';
import { titledWithShop } from '../../lib/seo/page-title';

/**
 * The page a URL redirect rule answering `410` renders
 * (`specs/213-url-redirects/contracts/storefront-map.md` §6; research R-13).
 *
 * The middleware rewrites a `gone` decision here with status `410` and stamps
 * `x-endora-gone: 1` on the request it hands on; it removes that header from
 * every incoming request. So this page renders only behind the middleware's own
 * rewrite, and `/gone` asked for directly is the ordinary not-found — with the
 * module on or off. `gone` is a reserved, language-neutral segment: a CMS page
 * slugged `gone` is not served at `/gone`.
 *
 * One sentence saying what happened, one saying what was not lost, and two ways
 * on — the home page and the search — as the not-found page offers.
 */
export const dynamic = 'force-dynamic';

/** Not indexed: the address is gone, and the `410` says so to a crawler too. */
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await goneCopy();
  return { title: await titledWithShop(t('content.gone.documentTitle')), robots: { index: false, follow: false } };
}

async function goneCopy() {
  const requestHeaders = await headers();
  const prefix = requestHeaders.get(LANGUAGE_PREFIX_REQUEST_HEADER) ?? '';
  return {
    t: tForLocale(await rewrittenPageLocale(requestHeaders)),
    rewritten: requestHeaders.get(GONE_REQUEST_HEADER) === '1',
    home: prefix === '' ? '/' : `/${prefix}`,
    search: `${prefix === '' ? '' : `/${prefix}`}/search`,
  };
}

export default async function GonePage(): Promise<ReactNode> {
  const { t, rewritten, home, search } = await goneCopy();
  if (!rewritten) notFound();

  return (
    <PageNotice status={t('content.gone.status')} heading={t('content.gone.heading')} body={t('content.gone.body')}>
      <a href={home} className="btn btn--primary btn--lg min-h-[44px]">
        {t('content.gone.home')}
      </a>
      <a href={search} className="btn btn--lg min-h-[44px]">
        {t('content.gone.search')}
      </a>
    </PageNotice>
  );
}
