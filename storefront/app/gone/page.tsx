import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { CATALOGUE_LOCALES, tForLocale } from '../../lib/i18n/messages';
import { resolveLocaleWithoutConfig } from '../../lib/i18n/locale';
import { LANGUAGE_PREFIX_REQUEST_HEADER, LANGUAGE_REQUEST_HEADER } from '../../lib/i18n/locale-path';
import { FALLBACK_LOCALE } from '../../lib/i18n/document-locale';
import { GONE_REQUEST_HEADER } from '../../lib/redirects/internal-headers';
import { getServerContext } from '../../lib/server-context';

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
  return { title: t('content.gone.documentTitle'), robots: { index: false, follow: false } };
}

async function goneCopy() {
  const requestHeaders = await headers();
  const prefix = requestHeaders.get(LANGUAGE_PREFIX_REQUEST_HEADER) ?? '';
  return {
    t: tForLocale(await goneLocale(requestHeaders)),
    rewritten: requestHeaders.get(GONE_REQUEST_HEADER) === '1',
    home: prefix === '' ? '/' : `/${prefix}`,
    search: `${prefix === '' ? '' : `/${prefix}`}/search`,
  };
}

/**
 * The language of the document the root layout stamps on `<html lang>`: the path's, else the
 * channel's default (feature 167). A visitor's `Accept-Language` decides nothing for a rendered
 * page, and a crawler sends none, so a gone address without a language prefix is told in the
 * shop's own language rather than the platform's fallback under a Polish `<html lang>`.
 * Only when that context cannot be read does the path's language, then the browser's, decide.
 */
async function goneLocale(requestHeaders: Awaited<ReturnType<typeof headers>>): Promise<string> {
  try {
    return (await getServerContext()).locale;
  } catch {
    const pathLanguage = requestHeaders.get(LANGUAGE_REQUEST_HEADER);
    const acceptLanguage = requestHeaders.get('accept-language');
    return resolveLocaleWithoutConfig({
      acceptLanguage: [pathLanguage, acceptLanguage].filter((v): v is string => Boolean(v)).join(',') || null,
      available: CATALOGUE_LOCALES,
      fallback: FALLBACK_LOCALE,
    });
  }
}

export default async function GonePage(): Promise<ReactNode> {
  const { t, rewritten, home, search } = await goneCopy();
  if (!rewritten) notFound();

  return (
    <section className="mx-auto flex max-w-[1360px] flex-col items-start px-[24px] pb-[96px] pt-[64px]">
      <div className="max-w-[62ch]">
        <p className="m-0 inline-flex items-center gap-[8px] rounded-full border border-line bg-surface-alt px-[10px] py-[6px] font-mono text-[11px] uppercase tracking-[0.08em] text-muted">
          {t('content.gone.status')}
        </p>
        <h1 className="mb-[12px] mt-[20px] text-[clamp(28px,4vw,40px)] leading-[1.15] tracking-[-0.02em]">
          {t('content.gone.heading')}
        </h1>
        <p className="m-0 text-[15px] leading-[1.55] text-muted">{t('content.gone.body')}</p>
        <p className="m-0 mt-[28px] flex flex-wrap items-center gap-[12px]">
          <a href={home} className="btn btn--primary btn--lg min-h-[44px]">
            {t('content.gone.home')}
          </a>
          <a href={search} className="btn btn--lg min-h-[44px]">
            {t('content.gone.search')}
          </a>
        </p>
      </div>
    </section>
  );
}
