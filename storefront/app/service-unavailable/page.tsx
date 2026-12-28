import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { CATALOGUE_LOCALES, tForLocale } from '../../lib/i18n/messages';
import { resolveLocaleWithoutConfig } from '../../lib/i18n/locale';
import { LANGUAGE_REQUEST_HEADER } from '../../lib/i18n/locale-path';
import { FALLBACK_LOCALE } from '../../lib/i18n/document-locale';
import { RetryIcon, TryAgainNotice } from '../../components/TryAgainNotice';
import { UNAVAILABLE_RETRY_HEADER, safeRetryTarget } from '../../lib/service-unavailable';

/**
 * The document a buyer gets when this storefront cannot reach its backend.
 *
 * It is served by the reachability gate in `middleware.ts`, which rewrites here
 * with **`503 Service Unavailable`** and a `Retry-After` — the status is the
 * whole point, and the reasoning for where it is set is in
 * `lib/api/backend-reachability.ts`. The buyer's own URL is unchanged, so the
 * retry below is a retry of the page they asked for.
 *
 * ## It fetches nothing, and that is a constraint rather than a preference
 *
 * Every read on this page would be a read against the backend that is down. So
 * the whole document is composed from the request and the in-tree catalogue: no
 * `getServerContext()`, no chrome, no channel theme, no support address. The
 * root layout takes its bare-document branch for the same reason.
 *
 * That is also the right *design*. During an outage the header's megamenu, cart
 * badge and user pill have no data to render from, and a page that offered
 * links to a catalogue that is equally unreachable would be offering dead text.
 * What is left is what can be honoured: one sentence saying what happened, one
 * saying what has *not* been lost, and one action (Occam's Razor; Law of
 * Prägnanz).
 *
 * ## Accessibility
 *
 * - The state is carried by an icon **and** a word, never by the amber alone
 *   (WCAG 2.2 AA, 1.4.1); the icon is `aria-hidden` because the word beside it
 *   already says it.
 * - There is no auto-refresh. A `<meta http-equiv="refresh">` would move a
 *   reader out from under themselves on a timer they cannot extend or turn off,
 *   which fails SC 2.2.1 (Timing Adjustable). The retry is the buyer's to take.
 * - Nothing on this page changes after it is painted, so it carries no live
 *   region: SC 4.1.3 is about status *changes*, and announcing a static heading
 *   twice is noise.
 * - No animation, so nothing to guard behind `prefers-reduced-motion`.
 */
export const dynamic = 'force-dynamic';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/` FR-010, and
 * `contracts/seo-declarations.md` §2 — silence here is a finding).
 *
 * The reasoning is `app/offline/page.tsx`': a document served *instead of* a
 * page would, if indexed, rank the shop for its own failure state. The `503`
 * says the same thing to a crawler that respects it; this says it to one that
 * only reads the document.
 */
export async function generateMetadata(): Promise<Metadata> {
  const t = tForLocale(await outageLocale());
  return {
    title: t('serviceUnavailable.documentTitle'),
    robots: { index: false, follow: false },
  };
}

/**
 * The language to answer in, resolved from the request alone.
 *
 * Shared with the root layout's bare-document branch so `<html lang>` and the
 * words inside it cannot disagree.
 */
export async function outageLocale(): Promise<string> {
  const requestHeaders = await headers();
  // Feature 167 — the path language, when the middleware could parse it from the
  // last-known channel identity, ahead of the browser's preference.
  const pathLanguage = requestHeaders.get(LANGUAGE_REQUEST_HEADER);
  const acceptLanguage = requestHeaders.get('accept-language');
  return resolveLocaleWithoutConfig({
    acceptLanguage: [pathLanguage, acceptLanguage].filter((v): v is string => Boolean(v)).join(',') || null,
    available: CATALOGUE_LOCALES,
    fallback: FALLBACK_LOCALE,
  });
}

export default async function ServiceUnavailablePage(): Promise<ReactNode> {
  const requestHeaders = await headers();
  const t = tForLocale(await outageLocale());
  const retryTarget = safeRetryTarget(requestHeaders.get(UNAVAILABLE_RETRY_HEADER));

  return (
    <TryAgainNotice
      status={t('serviceUnavailable.status')}
      heading={t('serviceUnavailable.heading')}
      body={t('serviceUnavailable.body')}
      action={
        <a href={retryTarget} className="btn btn--primary btn--lg min-h-[44px]">
          <RetryIcon />
          {t('serviceUnavailable.retry')}
        </a>
      }
      retryHint={t('serviceUnavailable.retryHint')}
      reassurance={t('serviceUnavailable.reassurance')}
    />
  );
}
