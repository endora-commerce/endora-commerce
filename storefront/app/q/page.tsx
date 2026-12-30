import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { pageTitle } from '../../lib/seo/page-title';

/**
 * The address of a printed QR code (`specs/225-asset-qr-codes/`) as a page. The middleware answers
 * `/q/<code>` itself and rewrites here, with status `404`, when the code leads to no open file; Next
 * renders `not-found.tsx` beside this file for that status, and for this call.
 */
export const dynamic = 'force-dynamic';

/** Not indexed: the address belongs to a print, not to a search result. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('content.assetCode.documentTitle'), robots: { index: false, follow: false } };
}

export default function AssetCodePage(): never {
  notFound();
}
