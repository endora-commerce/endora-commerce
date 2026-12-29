import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getRfqById } from '../../../../lib/api/rfq';
import { getSessionCookie } from '../../../../lib/session';
import { getServerContext } from '../../../../lib/server-context';
import { StorefrontApiError } from '../../../../lib/api/client';
import { RfqSuccessPanel } from '../../../../components/rfq/RfqSuccessPanel';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { pageTitle } from '../../../../lib/seo/page-title';

/**
 * Quote Request Success Page (feature 008). Reached after a buyer submits a
 * quote request from `/quote-request`. Mirrors the checkout success page: shows
 * the customer-facing business RFQ ID (not the UUID) and a next-steps hint.
 * Authenticated, transactional → noindex.
 *
 * Lives in the `(commerce)` route group — like the checkout success page — so
 * it renders the centred confirmation chrome rather than the account sidebar.
 * Its static `success` segment still wins over the `(account)` `[id]` dynamic
 * route, so `/quote-requests/success` always lands here.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('quoteRequest.success.title'), robots: { index: false, follow: false } };
}

export default async function QuoteRequestSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  const { id } = await searchParams;
  if (!session) return await localeRedirect('/login?next=/quote-requests');
  if (!id) return await localeRedirect('/quote-requests');

  let rfq;
  try {
    rfq = await getRfqById(session, id);
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 404) {
      return await localeRedirect('/quote-requests');
    }
    throw err;
  }

  const { locale } = await getServerContext();
  return <RfqSuccessPanel businessId={rfq.businessId} rfqId={rfq.id} locale={locale} />;
}
