import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { PageNotice } from '../../components/PageNotice';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';
import { rewrittenPageLocale } from '../../lib/i18n/rewritten-page-locale';
import { ASSET_CODE_UNAVAILABLE_REQUEST_HEADER } from '../../lib/asset-codes/headers';

/**
 * The page behind a printed QR code whose file cannot be opened (`specs/225-asset-qr-codes/`): the
 * file is private or deleted, or the code was never issued. It says the same in every case.
 *
 * The middleware answers `/q/<code>` itself and rewrites here, with status `404`, only then. Asked
 * for directly this address is the ordinary not-found.
 */
export const dynamic = 'force-dynamic';

/** Not indexed: the address belongs to a print, not to a search result. */
export async function generateMetadata(): Promise<Metadata> {
  const t = tForLocale(await rewrittenPageLocale(await headers()));
  return { title: t('content.assetCode.documentTitle'), robots: { index: false, follow: false } };
}

export default async function AssetCodeUnavailablePage(): Promise<ReactNode> {
  const requestHeaders = await headers();
  if (requestHeaders.get(ASSET_CODE_UNAVAILABLE_REQUEST_HEADER) !== '1') notFound();
  const t = tForLocale(await rewrittenPageLocale(requestHeaders));
  return (
    <PageNotice
      status={t('content.assetCode.status')}
      heading={t('content.assetCode.heading')}
      body={t('content.assetCode.body')}
    >
      <LocalizedLink href="/" className="btn btn--primary btn--lg min-h-[44px]">
        {t('content.assetCode.home')}
      </LocalizedLink>
    </PageNotice>
  );
}
