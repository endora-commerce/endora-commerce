import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { PageNotice } from '../../components/PageNotice';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';
import { rewrittenPageLocale } from '../../lib/i18n/rewritten-page-locale';
import { titledWithShop } from '../../lib/seo/page-title';

/**
 * What a visitor sees behind a printed QR code whose file cannot be opened
 * (`specs/225-asset-qr-codes/` FR-005): the file is private or deleted, or the code was never issued.
 * It says the same in every case.
 */

/** Not indexed: the address belongs to a print, not to a search result. */
export async function generateMetadata(): Promise<Metadata> {
  const t = tForLocale(await rewrittenPageLocale(await headers()));
  return { title: await titledWithShop(t('content.assetCode.documentTitle')), robots: { index: false, follow: false } };
}

export default async function AssetCodeNotFound(): Promise<ReactNode> {
  const t = tForLocale(await rewrittenPageLocale(await headers()));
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
