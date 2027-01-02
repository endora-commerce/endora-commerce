import type { ReactNode } from 'react';
import type { Metadata, Viewport } from 'next';
import { Header } from '../components/Header';
import { PageLocaleSwitcher } from '../components/PageLocaleSwitcher';
import { ReloadOnLanguageChange } from '../components/ReloadOnLanguageChange';
import { NewsletterSignup } from '../components/newsletter/NewsletterSignup';
import { Footer } from '../components/Footer';
import { isPersonalOrganization } from '../lib/account/organization-area';
import { getFooterLinks } from '../lib/footer-links';
import { MobileTabBar } from '../components/mobile/MobileTabBar';
import { tForLocale } from '../lib/i18n/messages';
import { Hook } from '../components/Hook';
import { PwaRegister } from '../components/PwaRegister';
import { ScrollTopAfterSubmit } from '../components/ScrollTopAfterSubmit';
import { InstallPrompt } from '../components/pwa/InstallPrompt';
import { PushOptIn } from '../components/pwa/PushOptIn';
import { SpeculationRules } from '../components/SpeculationRules';
import { RouteTransition } from '../components/RouteTransition';
import { NavigationFeedback } from '../components/NavigationFeedback';
import { CartMergeToast } from '../components/CartMergeToast';
import { CheckoutHeader } from '../components/checkout/CheckoutHeader';
import { HeaderSwitch } from '../components/HeaderSwitch';
import { PageShell } from '../components/PageShell';
import { getActiveMegamenu } from '../lib/api/megamenu';
import { getServerContext } from '../lib/server-context';
import { LocalePathProvider } from '../lib/i18n/localized-link';
import { loadTranslationOverrides } from '../lib/i18n/overrides';
import { TranslationOverridesProvider } from '../lib/i18n/translation-overrides';
import { localizePath } from '../lib/i18n/locale-path';
import { blockPresenceOf } from '../lib/page-builder/presence';
import { BlockRenderScope } from '../components/BlockRenderScope';
import { siteUrl } from '../lib/seo/site-url';
import { pageOrigin } from '../lib/seo/page-origin';
import { generatorMarker } from '../lib/generator-marker.mjs';
import { StorefrontDocument } from '../lib/theme/StorefrontDocument';
import { fetchDictionary } from '../lib/dictionary/client';
import { DictionaryProvider } from '../lib/dictionary/DictionaryProvider';
import { getCartItemCount } from '../lib/api/cart';
import { getUnreadNotificationCount } from '../lib/api/customer-notifications';
import { format } from '../lib/i18n/format';
import { getMe, type MeResult } from '../lib/api/account';
import { offersNewsletterSignup } from '../lib/api/newsletter';
import { StorefrontApiError } from '../lib/api/client';
import { getSalesChannelAccess } from '../lib/api/sales-channel';
import { signOutAction } from '../lib/actions/sign-out';
import { ChannelAccessDenied } from '../components/ChannelAccessDenied';
import { redirect } from 'next/navigation';
import { getSpeculationRulesConfig } from '../lib/api/speculation-rules';
import { getGoogleAnalyticsConfig } from '../lib/api/analytics-config';
import { GoogleAnalytics } from '../components/analytics/GoogleAnalytics';
import { getLinkedInAdsConfig } from '../lib/api/linkedin-config';
import { LinkedInInsightTag } from '../components/analytics/LinkedInInsightTag';
import { getMetaAdsConfig } from '../lib/api/meta-config';
import { MetaPixel } from '../components/analytics/MetaPixel';
import { getGoogleTagManagerConfig } from '../lib/api/gtm-config';
import { GoogleTagManager } from '../components/analytics/GoogleTagManager';
import { GtmProvider } from '../components/analytics/GtmProvider';
import { AnalyticsProvider } from '../components/analytics/AnalyticsProvider';
import { ConsentBanner } from '../components/analytics/ConsentBanner';
import { CookieConsentMessage } from '../components/analytics/CookieConsentMessage';
import { getAnonCartCookie, getSessionCookie } from '../lib/session';
import { headers } from 'next/headers';
import { isSecretBearingPath } from '../lib/analytics/secret-paths';
import { isConsentLinkPath } from '../lib/consent/withdraw-landing';
import { DEFAULT_STOREFRONT_THEME_CODE } from '../lib/theme/instance-themes';
import { UNAVAILABLE_HEADER } from '../lib/service-unavailable';
import {
  ROBOTS_DEFAULT_REQUEST_HEADER,
  robotsDirectiveFromHeader,
  type RobotsDirective,
} from '../lib/seo/robots-directive';
import { outageLocale } from './service-unavailable/page';
import './globals.css';
import { REFERENCE_BRAND_NAME } from '../lib/theme/reference-brand';
import { layoutTitle } from '../lib/seo/page-title';
import { buildVersion } from '../lib/pwa/build-version';

/**
 * Did the reachability gate rewrite this request to the unavailable notice?
 *
 * A request header rather than the pathname: the rewrite deliberately leaves
 * the buyer's own URL in place, so `x-pathname` still names the page they asked
 * for and there is nothing in the path to branch on.
 */
async function isUnreachableBackendRender(): Promise<boolean> {
  return (await headers()).get(UNAVAILABLE_HEADER) === '1';
}

/**
 * The sales channel's default robots directive for this request, or `null`.
 *
 * `middleware.ts` resolves the channel's policy and writes it into a request
 * header — or deletes the header — on every request, so what is read here is
 * never a client's (`specs/144-seo-search-engine-robots/`).
 *
 * It is rendered below as an element of its own and **not** through the
 * `metadata` export. Next's metadata replaces `robots` between a layout and a
 * page rather than merging it, so a default declared there would vanish on
 * every route that declares `robots` for itself; an element rendered here is
 * hoisted into `<head>` beside the page's own tag and no page can remove it.
 * A document may therefore carry two robots tags, and a search engine applies
 * the more restrictive of them — the default only ever adds a restriction.
 * `test/seo/layout-robots.test.ts` holds this file to that.
 */
async function defaultRobotsDirective(): Promise<RobotsDirective | null> {
  return robotsDirectiveFromHeader((await headers()).get(ROBOTS_DEFAULT_REQUEST_HEADER));
}

/**
 * Who is signed in, and whether this store serves them
 * (`specs/154-sales-channel-access/contracts/storefront-ux.md` §4).
 *
 * The identity read is the one call of every page that answers for the buyer
 * rather than for the store, so it is where a refusal of the buyer is met:
 *
 *  - `not_permitted` — the account's Organization may not use this store. The
 *    page is replaced by `ChannelAccessDenied`; every read under it would be
 *    refused.
 *  - `sign_in_required` — the store is closed to anonymous visitors and the
 *    session cookie no longer names a customer. The middleware let the cookie
 *    through; the buyer is sent to sign in again rather than shown a shop built
 *    from refused reads.
 *
 * Any other failure is the signed-out state, as it always was: the header must
 * render whatever the identity read did.
 */
interface ViewerRead {
  me: MeResult | null;
  refusal: 'not_permitted' | 'sign_in_required' | null;
}

async function readViewer(session: string): Promise<ViewerRead> {
  try {
    return { me: await getMe(session), refusal: null };
  } catch (err) {
    if (err instanceof StorefrontApiError && err.code === 'SALES_CHANNEL_NOT_PERMITTED') {
      return { me: null, refusal: 'not_permitted' };
    }
    if (err instanceof StorefrontApiError && err.code === 'SALES_CHANNEL_SIGN_IN_REQUIRED') {
      return { me: null, refusal: 'sign_in_required' };
    }
    return { me: null, refusal: null };
  }
}

/**
 * `metadataBase` is what makes every route's `alternates.canonical` a **path**
 * (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-012). It is the page's origin,
 * declared once, here: the request channel's storefront origin, the one its
 * sitemap lists, else `siteUrl()` (`lib/seo/page-origin.ts`). A route that
 * spelled its own absolute URL would go on naming the old origin after a move,
 * with nothing to notice. During an outage no channel can be read, so the
 * outage render stays on `siteUrl()`.
 *
 * The default title and description are in the page's language (issue #85).
 * `generator` names the platform, with no version, unless the deployment
 * switched the marker off (issue #2623).
 * During an outage the language comes from the request alone, as the layout's
 * bare-document branch takes it: every backend read would fail.
 */
export async function generateMetadata(): Promise<Metadata> {
  const outage = await isUnreachableBackendRender();
  const locale = outage ? await outageLocale() : (await getServerContext()).locale;
  const metadataBase = outage ? siteUrl() : await pageOrigin();
  const t = tForLocale(locale);
  return {
    metadataBase,
    // A page without a title of its own shows the shop's name (issue #3797).
    title: outage ? REFERENCE_BRAND_NAME : await layoutTitle(),
    description: t('chrome.layout.description'),
    manifest: '/manifest.webmanifest',
    // Read as a literal `process.env.<NAME>` so Next inlines the value the build
    // saw, the one the `X-Powered-By` header was made from (issue #2623). Null
    // when switched off, which Next renders as no tag at all.
    generator: generatorMarker(process.env.STOREFRONT_GENERATOR_MARKER),
  };
}

/**
 * Feature 044 — the mobile experience uses fixed top/bottom chrome (bottom
 * tab bar, sticky action bars). `viewportFit: 'cover'` lets `env(safe-area-inset-*)`
 * resolve to real notch / home-indicator insets so that chrome is neither
 * clipped nor floating over content on notched devices.
 */
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

/**
 * Force dynamic rendering tree-wide. The reference theme is SSR-first
 * (Principle VII) and every page reads request headers (locale, sales
 * channel) before fetching the backend. Themes that want a static
 * landing or marketing page override `dynamic` per-route.
 */
export const dynamic = 'force-dynamic';

/**
 * Root layout — fetches the i18n config server-side, resolves the active
 * locale from the request, and stamps `<html lang>` accordingly so search
 * engines and LLM crawlers see the correct language without JavaScript
 * (Principle VII / FR-103).
 */
export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}): Promise<ReactNode> {
  // The reachability gate in `middleware.ts` rewrote this request to the
  // service-unavailable notice because the backend cannot be reached. Every
  // read below would fail — `getServerContext()` first, on `getI18nConfig()`,
  // which is the throw this whole feature exists to replace — so the layout
  // returns the document shell and nothing else.
  //
  // It is not only a necessity. The header's megamenu, cart badge and user pill
  // have no data during an outage, and the footer's links point at pages that
  // are equally unreachable; chrome rendered from defaults would be chrome that
  // lies. See `app/service-unavailable/page.tsx`.
  const robotsDefault = await defaultRobotsDirective();
  if (await isUnreachableBackendRender()) {
    return (
      <StorefrontDocument
        lang={await outageLocale()}
        theme={{ code: DEFAULT_STOREFRONT_THEME_CODE, unknownRequest: null }}
      >
        {robotsDefault !== null ? <meta name="robots" content={robotsDefault} /> : null}
        <PageShell>
          <main id="main-content" tabIndex={-1} className="flex-1">
            {children}
          </main>
        </PageShell>
      </StorefrontDocument>
    );
  }

  const { config, locale, currency, ctx, theme, modules, brandTokens, urlState, anonymousAccess } = await getServerContext();
  const t = tForLocale(locale);
  // `specs/181-guest-complaints/` design review F-2 — the guest's tracking and verification
  // pages carry a bearer token in their address, as every page an e-mail links to does: no
  // third-party tag is loaded on them.
  const requestHeaders = await headers();
  const trackers = !isSecretBearingPath(`${requestHeaders.get('x-pathname') ?? ''}${requestHeaders.get('x-search') ?? ''}`);
  // Feature 036 US5 — checkout uses a minimal, logo-only header. The full vs
  // minimal switch is decided per-route by the <HeaderSwitch> client component
  // (`usePathname`), because this Server-Component layout is NOT re-run on
  // client-side navigations and so cannot decide the header itself without it
  // "sticking" across routes. We therefore always fetch the chrome data.
  const session = await getSessionCookie();
  const anon = await getAnonCartCookie();
  const cartJar = {
    ...(session ? { session } : {}),
    ...(anon ? { anon } : {}),
  };
  const [
    megamenu,
    dictionary,
    cartItemCount,
    viewer,
    speculation,
    gaConfig,
    linkedInConfig,
    metaConfig,
    gtmConfig,
    sessionUnread,
    translationOverrides,
    footerLinks,
    newsletterOffered,
  ] = await Promise.all([
    getActiveMegamenu(ctx),
    fetchDictionary({ ctx }),
    // Header cart-icon badge. Never blocks the render — getCartItemCount
    // swallows all errors and returns 0 on the worst case.
    session || anon ? getCartItemCount(cartJar) : Promise.resolve(0),
    // Header user pill. Best-effort — a missing/expired session must render the
    // signed-out state, never crash the layout. A channel refusal is the one
    // failure it acts on (see `readViewer`).
    session ? readViewer(session) : Promise.resolve<ViewerRead>({ me: null, refusal: null }),
    // Speculation Rules toggle (Settings module). Best-effort — defaults to
    // enabled + 'moderate' on any read error.
    getSpeculationRulesConfig(),
    // Feature 049 — per-channel Google Analytics config. Best-effort; returns a
    // disabled config on any read error so analytics never breaks the render.
    getGoogleAnalyticsConfig(ctx),
    // Features 063 / 064 — per-channel ad-platform configs, same best-effort
    // contract as GA above.
    getLinkedInAdsConfig(ctx),
    getMetaAdsConfig(ctx),
    // Feature 066 — per-channel Google Tag Manager config, same best-effort
    // contract again.
    getGoogleTagManagerConfig(ctx),
    // `specs/179-rfq-and-customer-notifications/` FR-051 — the account entry's
    // unread count, beside the cart count: only with a session and while the
    // centre is present. Never blocks the render — a failed read is 0, logged.
    // Re-rendered by the centre's writes (`revalidatePath('/', 'layout')`); no polling.
    session && modules.isPresent('customer_notifications')
      ? getUnreadNotificationCount(session, ctx.salesChannelCode, ctx.locale)
      : Promise.resolve(0),
    // Spec 206 (FR-054) — the operator's wording for this language and channel, which
    // `getServerContext()` already loaded for the server components: the same cached read,
    // handed to the client components below through `TranslationOverridesProvider`.
    loadTranslationOverrides(locale, ctx.salesChannelCode),
    // The footer's categories and information pages: two cached reads, never a failed render.
    getFooterLinks(ctx, locale, anonymousAccess, modules),
    offersNewsletterSignup(ctx, { anonymousAccess, modules }),
  ]);
  const me = viewer.me;
  // Read beside the identity, counted only for a buyer the identity read confirmed.
  const unreadNotificationCount = me ? sessionUnread : 0;
  // Spec 215 — withdrawing a consent by an e-mail's link needs no access to this store, so a visitor's
  // own session must not stand in the way of it either.
  const pathname = (await headers()).get('x-pathname');
  const refusal = isConsentLinkPath(pathname) ? null : viewer.refusal;
  if (refusal === 'sign_in_required') {
    // Feature 167 — `x-pathname` is the logical path; the visitor comes back to it
    // under the current prefix, through the prefixed session-expired page.
    redirect(localizePath(`/session-expired?next=${encodeURIComponent(localizePath(pathname ?? '/', urlState))}`, urlState));
  }
  // Asked only on a refusal: it is the viewer's own answer and is never cached.
  const access = refusal === 'not_permitted' ? await getSalesChannelAccess(ctx) : null;
  return (
    // <html lang> + <html data-theme>. Both are server-stamped: the locale for
    // crawlers, the theme because the channel's token set has to be in the
    // first byte of HTML or the buyer sees the reference brand and then the
    // channel's (feature 005-sales-channels).
    //
    // `theme` is the whole decision, not the code alone: the document also
    // carries `data-theme-requested` when the channel named a theme this
    // storefront does not have, and deriving that inside the component is what
    // stops a caller from forgetting it (feature 102).
    // `brandTokens` (feature 163): the channel's brand as `<style id="cmsb">` in
    // the head, server-rendered so the first paint is already on brand.
    // `locale` is the path language (feature 167, FR-022): `<html lang>` follows the URL.
    <StorefrontDocument lang={locale} theme={theme} brandTokens={brandTokens}>
      {robotsDefault !== null ? <meta name="robots" content={robotsDefault} /> : null}
      {/* Feature 167 — every link below gets the current language's prefix through
          `LocalizedLink` / `useLocalizedPath`, which read this. */}
      <LocalePathProvider value={urlState}>
      <ReloadOnLanguageChange />
      <ScrollTopAfterSubmit />
      {/* Spec 206 — client components read the operator's wording through `useTranslator`,
          which reads this: the overridden entries only, never the catalogue. */}
      <TranslationOverridesProvider value={translationOverrides}>
      {/* Feature 141 — every Page Builder tree below renders the installed
          modules' blocks under one presence answer: the modules the backend
          reports as not present, resolved once here. */}
      <BlockRenderScope presence={blockPresenceOf(modules)} language={locale}>
      <DictionaryProvider
        initialDictionary={dictionary}
        locale={locale}
        channel={ctx.salesChannelCode}
      >
        <PageShell>
          {/* Bypass Blocks (WCAG 2.4.1). The first tab stop on every page,
              visible only while focused, so a keyboard reader is not made to
              traverse the header and the megamenu on every navigation. It is
              the first child of the layout deliberately: the tab order is the
              document order, and a skip link that is not first skips nothing.
              `conformance:storefront` asserts both halves — that it is there,
              and that one Tab reaches it. */}
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:absolute focus:left-[16px] focus:top-[16px] focus:z-50 focus:rounded-[4px] focus:bg-bg focus:px-[16px] focus:py-[10px] focus:text-fg focus:outline-none focus:ring-2 focus:ring-ring"
          >
            {t('a11y.skipToContent')}
          </a>
          {/* Client-side navigation feedback. It replaces the route-level
              `loading.tsx` skeleton and adds no Suspense boundary, so every
              page keeps setting its own response status. Silent below 200 ms;
              see the component for the timings and their reasons. */}
          <NavigationFeedback
            label={t('a11y.navigating')}
            slowLabel={t('a11y.navigatingSlow')}
          />
          <HeaderSwitch
            minimal={<CheckoutHeader />}
            full={
              <>
                <Hook code="header.top" />
                <Header
                  config={config}
                  locale={locale}
                  {...(currency !== undefined ? { currency } : {})}
                  cartItemCount={cartItemCount}
                  megamenu={megamenu}
                  user={me}
                  salesChannelCode={ctx.salesChannelCode}
                  signInRequired={!anonymousAccess && me === null}
                  modules={modules}
                  unreadNotificationCount={unreadNotificationCount}
                  languageSwitcher={<PageLocaleSwitcher label={t('header.language')} homeLabel={t('nav.home')} />}
                />
                <Hook code="header.bottom" />
              </>
            }
          />
          <main id="main-content" tabIndex={-1} className="flex-1">
            {/* Feature 037 — post-login cart-merge confirmation. The
                component reads its own flash cookie, so it renders to
                `null` on every page except the one that immediately
                follows a successful merge. */}
            <CartMergeToast />
            {/* Feature 046 — PWA install prompt + push opt-in. Both render to
                null unless supported and enabled (graceful degradation). */}
            <InstallPrompt locale={locale} />
            {/* A closed channel takes a subscription from a signed-in buyer only. */}
            {anonymousAccess || ctx.viewerSession ? <PushOptIn locale={locale} /> : null}
            <Hook code="page.top" />
            {refusal === 'not_permitted' ? (
              <ChannelAccessDenied locale={locale} access={access} signOut={signOutAction} />
            ) : (
              <RouteTransition>{children}</RouteTransition>
            )}
            <Hook code="page.bottom" />
          </main>
          {/* Footer is shown on every route, including checkout (the buyer
              still needs the legal/support links). */}
          <Hook code="footer.before" />
          <Footer
            locale={locale}
            // Signed in, the account says whether this is a consumer; a company is not offered the withdrawal.
            links={me?.organization ? { ...footerLinks, consumers: isPersonalOrganization(me.organization) } : footerLinks}
            modules={modules}
            newsletter={
              newsletterOffered && ctx.salesChannelCode ? (
                <NewsletterSignup
                  place="footer"
                  channelCode={ctx.salesChannelCode}
                  ctx={ctx}
                  locale={locale}
                  returnTo="/newsletter/subscribed?status=error"
                />
              ) : null
            }
            top={<Hook code="footer.top" />}
            bottom={<Hook code="footer.bottom" />}
            copyright={<Hook code="footer.copyright" />}
          />
          <Hook code="footer.after" />
          {/* Feature 044 / US1 — fixed bottom tab bar, shown up to 876px like
              the compact header (feature 179, WP-09a). Renders on every route;
              the body reserves its height while it is shown so it never covers
              content (globals.css). */}
          <MobileTabBar
            cartItemCount={cartItemCount}
            present={{
              quoteRequests: modules.isPresent('quote_requests'),
              quickOrder: modules.isPresent('quick_order'),
            }}
            {...(unreadNotificationCount > 0
              ? {
                  accountUnread: {
                    count: unreadNotificationCount,
                    label: format(t('chrome.header.accountUnread'), {
                      count: unreadNotificationCount.toLocaleString(locale),
                    }),
                  },
                }
              : {})}
            labels={{
              navigation: t('chrome.mobileTabBar.label'),
              home: t('nav.home'),
              quoteRequest: t('nav.quoteRequest'),
              quickOrder: t('nav.quickOrder.short'),
              cart: t('nav.cart'),
              account: t('nav.account'),
            }}
          />
        </PageShell>
      </DictionaryProvider>
      <PwaRegister locale={locale} version={buildVersion()} />
      <SpeculationRules enabled={speculation.enabled} eagerness={speculation.eagerness} />
      {trackers ? (
        <>
          {/* Feature 049 — Google Analytics 4. Renders nothing for untracked
              channels; page views are emitted per navigation by the provider. */}
          <GoogleAnalytics config={gaConfig} />
          <AnalyticsProvider config={gaConfig} salesChannelCode={ctx.salesChannelCode} />
          <LinkedInInsightTag config={linkedInConfig} />
          <MetaPixel config={metaConfig} />
          {/* Feature 066 — the operator's GTM container plus the client-side
              bootstrap for the platform's own dataLayer vocabulary. */}
          <GoogleTagManager config={gtmConfig} locale={locale} />
          <GtmProvider config={gtmConfig} salesChannelCode={ctx.salesChannelCode} />
        </>
      ) : null}
      {/* The prompt is owed whenever any enabled integration on the channel
          requires consent — not only Google Analytics (FR-015). */}
      <ConsentBanner
        platforms={[gaConfig, linkedInConfig, metaConfig, gtmConfig]}
        message={<CookieConsentMessage ctx={ctx} />}
        locale={locale}
      />
      </BlockRenderScope>
      </TranslationOverridesProvider>
    </LocalePathProvider>
    </StorefrontDocument>
  );
}
