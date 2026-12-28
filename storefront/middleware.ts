import { NextResponse } from 'next/server';
import type { NextFetchEvent, NextRequest } from 'next/server';
import {
  matchRedirect,
  trailingSlashRedirect,
  type CompiledRedirectMap,
  type RedirectDecision,
  type RedirectRequest,
  type TrailingSlashRedirect,
} from '@endora-commerce/contracts/url-redirect-matcher';
import type { BlogRouting } from '@endora-commerce/contracts';
import { backendReachability } from './lib/api/backend-reachability';
import {
  RETRY_AFTER_SECONDS,
  SERVICE_UNAVAILABLE_PATH,
  UNAVAILABLE_HEADER,
  UNAVAILABLE_RETRY_HEADER,
  gateDecision,
  safeRetryTarget,
} from './lib/service-unavailable';
import { readRobotsPolicy } from './lib/seo/crawler-policy';
import { readChannelIdentity, type ChannelIdentity } from './lib/channel/channel-identity';
import { blogRouteDecision, readBlogRouting } from './lib/blog/blog-routing';
import { SALES_CHANNEL_REQUEST_HEADER } from './lib/channel/channel-header';
import { closedStoreRedirect } from './lib/channel/closed-store';
import { markAnonymousPage } from './lib/pwa/anonymous-page';
import {
  LANGUAGE_PREFIX_REQUEST_HEADER,
  LANGUAGE_REQUEST_HEADER,
  isLanguageNeutral,
  localizePath,
  parseLocalePath,
  stripLocalePrefix,
  type LocaleParse,
  type UrlLanguageState,
} from './lib/i18n/locale-path';
import {
  ROBOTS_RESPONSE_HEADER,
  forwardListingPolicy,
  forwardRobotsDefault,
  isDocumentPath,
  robotsDirective,
  stampRobotsResponse,
  type RobotsDirective,
} from './lib/seo/robots-directive';
import { readRecentRedirectMap, readRedirectMap } from './lib/redirects/redirect-map';
import { recordRedirectHit, scheduleTelemetryFlush } from './lib/redirects/telemetry';
import { blogKeyHop } from './lib/redirects/blog-key-hop';
import { categoryKeyHop } from './lib/redirects/category-key-hop';
import type { KeyHopAnswer } from './lib/redirects/key-hop';
import { productKeyHop } from './lib/redirects/product-key-hop';
import { ASSET_CODE_UNAVAILABLE_REQUEST_HEADER } from './lib/asset-codes/headers';
import { ASSET_CODE_HEADER, ASSET_CODE_SEGMENT, assetCodeOf, isAssetCodePath, resolveAssetCode } from './lib/asset-codes/resolve';
import {
  GONE_REQUEST_HEADER,
  NOT_FOUND_LOG_REQUEST_HEADER,
  stripRedirectRequestHeaders,
} from './lib/redirects/internal-headers';

/**
 * Forwards the incoming request's pathname as `x-pathname` so server
 * components (which don't otherwise receive the pathname) can branch on it.
 * Used by the root layout to render the **minimal checkout chrome**
 * (logo-only header, no Megamenu / Footer) on `/checkout*` routes per
 * feature 036 US5.
 *
 * ## It is the one seam that puts a channel's default robots on a response
 *
 * An operator chooses, per sales channel, what search engines are told about
 * the whole storefront (`specs/144-seo-search-engine-robots/`). That choice
 * reaches a response here and nowhere else: as an `X-Robots-Tag` header on
 * everything this function sees, and as a request header from which the root
 * layout renders one extra `<meta name="robots">`. No route file takes part,
 * which is what keeps a route's own declaration the route's own.
 *
 * So the matcher covers everything except `/_next/static` — the files a search
 * engine can index include the sitemap, the optimised images and what is under
 * `public/`, and no other seam can add a per-channel header to those. The
 * function **branches first**: a path that is not a document gets the header
 * and nothing else — no reachability probe, no `x-pathname`, no rewrite — and
 * is otherwise served exactly as before. `isDocumentPath` is the matcher this
 * file had before it was widened, so "document" means what it always meant.
 *
 * The policy is read through a per-process cache (`lib/seo/crawler-policy.ts`)
 * that never rejects: a backend that cannot be asked costs a page nothing.
 *
 * ## It is also the storefront's status line for an unreachable backend
 *
 * A Next 15 App Router page render cannot answer `503` — measured, with the
 * evidence in `lib/api/backend-reachability.ts`' doc block — and middleware is
 * the one seam in front of the render that can. So the reachability gate lives
 * here, and it covers **every route the matcher covers**, which is every
 * document this storefront serves: a shop whose API is down is down on `/p/…`
 * and `/cart` exactly as it is on `/`, and the defect was only ever *measured*
 * on `/`.
 *
 * A rewrite rather than a redirect, deliberately. The buyer's URL is not wrong
 * and has not moved; it is momentarily unserveable, which is what `503` says.
 * A redirect would put `/service-unavailable` in the address bar, lose the page
 * they asked for, and — per
 * `specs/108-storefront-response-status/contracts/response-status.md` §3.1 —
 * claim a move that did not happen. `NextResponse.rewrite(target, { status })`
 * was measured to answer that status carrying the fully server-rendered
 * document at `target`, which is what makes this possible at all.
 *
 * **This gate never inspects an error the application raised.** It asks a
 * question only the transport can answer, so an application defect keeps
 * throwing and keeps answering `500` — see the discrimination section of
 * `backend-reachability.ts`.
 *
 * ## It names the sales channel, and keeps anonymous visitors off closed stores
 *
 * Every backend call names the channel it is made on
 * (`specs/154-sales-channel-access/contracts/storefront-ux.md` §1, owner
 * decision D1), because the backend decides who may use a store from that
 * name. A proxy may stamp `x-sales-channel` per host; when none did, this
 * function stamps the code of the channel the backend resolves for this
 * storefront, read through a per-process cache (`lib/channel/channel-identity.ts`)
 * on the crawler policy's terms. From here on the render, route handlers and
 * server actions all read one code, and the transport sends it on every call.
 *
 * The same read says whether the store is open to anonymous visitors. A document
 * requested without a session on a store that is not is redirected to the
 * sign-in page (§2) — rather than rendered from reads the backend refuses one by
 * one into an empty shop. Files are never redirected; the outage gate runs
 * first, so a backend that cannot be reached is still answered `503`.
 *
 * ## It tells the service worker which pages may be kept for offline use
 *
 * Only this function sees both the session cookie and the channel's rule, so a page
 * rendered without a session on a store open to anonymous visitors gets a response
 * header (`lib/pwa/anonymous-page.ts`), and the worker keeps no page without it. Another
 * one names the language prefix of the address, which the worker cannot know.
 *
 * ## It answers a printed QR code
 *
 * `/q/<code>` (`specs/225-asset-qr-codes/`) leads to a file of the assets library: see
 * {@link assetCodeAnswer}.
 *
 * ## It answers the channel's URL redirect rules, and the trailing slash
 *
 * `specs/213-url-redirects/contracts/storefront-map.md` §4. The channel's
 * public redirect map is read with the other facts (`lib/redirects/redirect-map.ts`,
 * never rejecting), and the published matcher decides right after the locale
 * parse — before the outage gate, the closed-store check and the language
 * redirect, so a moved address is answered in one hop even during an outage. A
 * file is matched on its raw path only. No map, or an empty one (the module off,
 * or on with no rule), skips the step: the answer is the one this function gave
 * before the feature (SC-007).
 *
 * `next.config.js` sets `skipTrailingSlashRedirect`, so a path ending in `/`
 * reaches this function: it is parsed and matched without the slash, and when no
 * rule answers, Next's own `308` is sent immediately after the rule step, with
 * nothing of this function's on it (research R-21). That runs whatever the
 * module's state, because the configuration change is static.
 *
 * A product's former URL keys are kept by `catalog`, not by a rule, so the map does not
 * know them. Before any language redirect to a `/p/<key>` address, the product resolve is
 * asked in the language it leads to, and a permanent answer is sent instead, in one hop
 * (`lib/redirects/product-key-hop.ts`). That follows `seo`'s switch, as the product's
 * own redirect does, whatever URL redirects' state. A blog entry's former key
 * (`lib/redirects/blog-key-hop.ts`) and a category's key of another language
 * (`lib/redirects/category-key-hop.ts`) are asked about the same way.
 */
export async function middleware(request: NextRequest, event?: NextFetchEvent): Promise<NextResponse> {
  // Spec 213 §5 — this runtime's rule-hit counts, flushed after the answer when a minute has passed.
  scheduleTelemetryFlush(event);
  const pathname = request.nextUrl.pathname;
  const search = request.nextUrl.search;
  const channelCode = request.headers.get(SALES_CHANNEL_REQUEST_HEADER) || undefined;
  const requestHeaders = new Headers(request.headers);
  // Spec 213 §4.2 — the internal headers are this function's to stamp, never a client's.
  stripRedirectRequestHeaders(requestHeaders);
  requestHeaders.delete(ASSET_CODE_UNAVAILABLE_REQUEST_HEADER);
  // Spec 213 §4.0 — what Next answered for a trailing slash before the middleware ran; the path
  // is parsed and matched without the slash, and this is sent only if no rule answers.
  const slash = trailingSlashRedirect(pathname, search);
  const path = slash === null ? pathname : pathname.slice(0, -1);

  if (!isDocumentPath(path)) {
    // A file, not a page. The directive, the channel, and the same care with
    // the request header as below — a missing file is answered by the not-found
    // page, which the root layout renders — and nothing else.
    const [policy, identity, heldMap] = await Promise.all([
      readRobotsPolicy(channelCode),
      identityOf(channelCode),
      readRedirectMap(channelCode),
    ]);
    const directive = robotsDirective(policy);
    // Spec 213 §4.1 — a legacy image or download address, on its raw path only.
    const { rule, map: redirectMap } = await currentRule(request, channelCode, heldMap, { rawPath: path, search, language: null });
    if (rule !== null) return ruleAnswer(request, requestHeaders, rule, channelCode, directive, null, redirectMap);
    if (slash !== null) return trailingSlashAnswer(request, slash);
    forwardRobotsDefault(requestHeaders, directive);
    forwardListingPolicy(requestHeaders, policy);
    stampChannel(requestHeaders, channelCode, identity);
    // Feature 167 — files carry no language; a client's value is never forwarded.
    requestHeaders.delete(LANGUAGE_REQUEST_HEADER);
    requestHeaders.delete(LANGUAGE_PREFIX_REQUEST_HEADER);
    return withRobots(NextResponse.next({ request: { headers: requestHeaders } }), directive);
  }

  // Feature 167 — never trust a language header a client sent (FR-018).
  requestHeaders.delete(LANGUAGE_REQUEST_HEADER);
  requestHeaders.delete(LANGUAGE_PREFIX_REQUEST_HEADER);
  requestHeaders.set('x-pathname', pathname);
  // `specs/181-guest-complaints/` design review F-1 — the query beside the path, so the
  // `(account)` layout can send a signed-out visitor back to the very page asked for.
  // Written or deleted on every document request, never a client's own.
  if (request.nextUrl.search) requestHeaders.set('x-search', request.nextUrl.search);
  else requestHeaders.delete('x-search');

  const decision = gateDecision({
    pathname,
    prefetch: request.headers.get('next-router-prefetch') !== null,
  });
  // Asked together: none waits for another, so a document costs one round of
  // latency however many questions the middleware has for the backend. One is asked later, on
  // its own: whether the product, category or blog entry a language redirect leads to has moved
  // (`lib/redirects/key-hop.ts`).
  const [policy, reachability, identity, blogRouting, heldMap] = await Promise.all([
    readRobotsPolicy(channelCode),
    decision === 'ask' ? backendReachability() : Promise.resolve(null),
    identityOf(channelCode),
    readBlogRouting(channelCode),
    readRedirectMap(channelCode),
  ]);
  const directive = robotsDirective(policy);
  // Written or deleted on every request, so the layout never reads a value a
  // client supplied.
  forwardRobotsDefault(requestHeaders, directive);
  forwardListingPolicy(requestHeaders, policy);
  stampChannel(requestHeaders, channelCode, identity);

  // Spec 225 — a printed QR code, answered here before the redirect rules, the closed-store check
  // and the languages: the file is public, and the address is one for the whole shop.
  if (isAssetCodePath(path)) return assetCodeAnswer(request, requestHeaders, path);

  // A page the render is about to answer: the service worker keeps it only when it is marked.
  const page = (response: NextResponse, languagePrefix = ''): NextResponse =>
    withRobots(
      markAnonymousPage(response, {
        hasSession: request.cookies.has(SESSION_COOKIE),
        anonymousAccess: identity?.anonymousAccess ?? null,
        languagePrefix,
      }),
      directive,
    );

  const urlLanguages = identity?.urlLanguages ?? [];
  const languageAware = urlLanguages.length > 0 && !isLanguageNeutral(path);
  const parsed: LocaleParse | null = languageAware
    ? parseLocalePath({
        pathname: path,
        search,
        acceptLanguage: request.headers.get('accept-language'),
        langCookie: request.cookies.get(LANG_COOKIE)?.value ?? null,
        languages: urlLanguages,
        aliases: identity?.urlLanguageAliases ?? [],
      })
    : null;

  // Spec 213 §4.1 — the channel's rules, raw and in the path's language. A language
  // redirect's target is re-parsed, so a language rule answers in one hop.
  const { rule, map: redirectMap } = await currentRule(request, channelCode, heldMap, {
    rawPath: path,
    search,
    language: ruleLanguage(parsed, urlLanguages, identity?.urlLanguageAliases ?? []),
  });
  if (rule !== null) return ruleAnswer(request, requestHeaders, rule, channelCode, directive, parsed, redirectMap);
  // §4.0 — no rule answered: what Next answered before, ahead of everything below.
  if (slash !== null) return trailingSlashAnswer(request, slash);
  // §4.2 — the not-found reporter runs only where the map asks for it.
  if (redirectMap?.notFoundLog === true) requestHeaders.set(NOT_FOUND_LOG_REQUEST_HEADER, '1');

  if (decision === 'unavailable' || reachability === 'unreachable') {
    // The outage notice is answered at the requested URL — never after a language
    // redirect (FR-017) — in the path's language when the prefix parses.
    if (parsed?.kind === 'render') requestHeaders.set(LANGUAGE_REQUEST_HEADER, parsed.languageCode);
    // The outage notice is a document of this channel like any other: it
    // carries the directive whenever one is known.
    return withRobots(unavailable(request, requestHeaders), directive);
  }

  if (parsed === null) {
    // No URL languages known, or a language-neutral path: as before this feature.
    const signIn = closedStoreRedirect({
      pathname,
      search: request.nextUrl.search,
      hasSession: Boolean(request.cookies.get(SESSION_COOKIE)?.value),
      anonymousAccess: identity?.anonymousAccess ?? null,
    });
    if (signIn !== null) {
      return withRobots(NextResponse.redirect(new URL(signIn, request.url), 307), directive);
    }
    if (pathname === OFFLINE_PATH) keepLanguageCookieOnly(request, requestHeaders);
    return page(NextResponse.next({ request: { headers: requestHeaders } }));
  }

  // Where the visitor is going, in language terms: the redirect's target, or this
  // URL when it renders. The closed-store check runs on its logical path, so a
  // closed store answers the prefixed sign-in page in one hop.
  const state = (current: string): UrlLanguageState => ({
    languages: urlLanguages,
    aliases: identity?.urlLanguageAliases ?? [],
    current,
  });
  const target =
    parsed.kind === 'render'
      ? {
          language: parsed.languageCode,
          logicalPath: parsed.logicalPath,
          search: request.nextUrl.search,
          browserUrl: `${pathname}${request.nextUrl.search}`,
        }
      : targetOf(parsed.location, urlLanguages, identity?.urlLanguageAliases ?? []);
  if (target !== null) {
    const signIn = closedStoreRedirect({
      pathname: target.logicalPath,
      search: target.search,
      next: target.browserUrl,
      hasSession: Boolean(request.cookies.get(SESSION_COOKIE)?.value),
      anonymousAccess: identity?.anonymousAccess ?? null,
    });
    if (signIn !== null) {
      const localized = localizePath(signIn, state(target.language));
      return withRobots(noStore(NextResponse.redirect(new URL(localized, request.url), 307)), directive);
    }
  }

  if (parsed.kind === 'redirect') {
    // A former key of a product or a blog entry, or a category's other key, is no rule of the map:
    // its page answers it. Asked here, in the language the visitor is being sent to, it is one hop
    // rather than two (`lib/redirects/key-hop.ts`). It depends on the visitor, as this redirect does.
    const moved = target === null ? null : await movedAddress(request, target, channelCode ?? identity?.code, blogRouting);
    if (moved !== null) return withRobots(noStore(locationResponse(request, moved.path, moved.permanent ? 308 : 307)), directive);
    return withRobots(languageRedirect(request, parsed), directive);
  }

  requestHeaders.set(LANGUAGE_REQUEST_HEADER, parsed.languageCode);
  requestHeaders.set(LANGUAGE_PREFIX_REQUEST_HEADER, parsed.prefix);
  requestHeaders.set('x-pathname', parsed.logicalPath);

  // Feature 171 — the operator's blog prefix of this language, mapped onto the
  // fixed `app/blog` route; `/blog` and a former prefix move to the current one.
  const blog = blogRouteDecision(parsed.logicalPath, blogRouting, parsed.languageCode);
  if (blog?.kind === 'redirect') {
    const location = localizePath(`${blog.path}${request.nextUrl.search}`, state(parsed.languageCode));
    const response = NextResponse.redirect(new URL(location, request.url), 301);
    // A property of the channel's settings, which an operator can change and change back: a browser
    // that kept this answer beside the opposite one would go round in a circle.
    response.headers.set('Cache-Control', 'private, no-store');
    return withRobots(response, directive);
  }
  if (blog?.kind === 'rewrite') {
    const rewritten = request.nextUrl.clone();
    rewritten.pathname = blog.path;
    return page(NextResponse.rewrite(rewritten, { request: { headers: requestHeaders } }), parsed.prefix);
  }

  if (parsed.prefix === '') {
    return page(NextResponse.next({ request: { headers: requestHeaders } }));
  }
  const rewritten = request.nextUrl.clone();
  rewritten.pathname = parsed.logicalPath;
  return page(NextResponse.rewrite(rewritten, { request: { headers: requestHeaders } }), parsed.prefix);
}

/**
 * The answer of `/q/<code>` (`specs/225-asset-qr-codes/`): a redirect to the file as it is now, the
 * "not available" page (`404`) when the backend knows no open file behind the code, and the outage
 * notice (`503`) when it did not say. Never cached, never indexed, and marked with
 * {@link ASSET_CODE_HEADER} — by which the admin's check before a print knows this shop serves codes.
 * A `HEAD`, which that check sends, is not counted as an opening.
 */
async function assetCodeAnswer(request: NextRequest, requestHeaders: Headers, path: string): Promise<NextResponse> {
  const code = assetCodeOf(path);
  const answer =
    code === null
      ? ({ kind: 'unavailable' } as const)
      : await resolveAssetCode(code, {
          count: request.method === 'GET',
          forwardedFor: request.headers.get('x-forwarded-for'),
        });
  let response: NextResponse;
  if (answer.kind === 'file') {
    response = NextResponse.redirect(answer.url, 302);
    // What the backend puts on its own redirect to a file.
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  } else if (answer.kind === 'unavailable') {
    requestHeaders.set(ASSET_CODE_UNAVAILABLE_REQUEST_HEADER, '1');
    response = NextResponse.rewrite(new URL(ASSET_CODE_SEGMENT, request.url), {
      status: 404,
      request: { headers: requestHeaders },
    });
  } else {
    response = unavailable(request, requestHeaders);
  }
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set(ASSET_CODE_HEADER, answer.kind === 'file' ? code! : 'none');
  response.headers.set(ROBOTS_RESPONSE_HEADER, 'noindex, nofollow');
  return response;
}

/** Where the product, category or blog entry a language redirect names by another key is in that language, or `null`. */
async function movedAddress(
  request: NextRequest,
  target: { readonly language: string; readonly logicalPath: string; readonly search: string },
  channelCode: string | undefined,
  routing: BlogRouting | null,
): Promise<KeyHopAnswer | null> {
  const question = {
    channelCode,
    languageCode: target.language,
    logicalPath: target.logicalPath,
    sessionCookie: request.cookies.get(SESSION_COOKIE)?.value ?? null,
    forwardedFor: request.headers.get('x-forwarded-for'),
  };
  const category = await categoryKeyHop(question);
  // A category's query is its listing's state — filters, sort, page — and goes along, as on its page.
  if (category !== null) return { ...category, path: `${category.path}${target.search}` };
  const path = (await productKeyHop(question)) ?? (await blogKeyHop({ ...question, routing }));
  return path === null ? null : { path, permanent: true };
}

/** The cookie the language switcher writes; read only to choose a 307's target (OR-11). */
const LANG_COOKIE = 'lang';

/** The page the service worker keeps for whoever uses the browser next (`app/offline`). */
const OFFLINE_PATH = '/offline';

/** Has the offline page rendered for nobody in particular: of the visitor's cookies, only the language. */
function keepLanguageCookieOnly(request: NextRequest, requestHeaders: Headers): void {
  const language = request.cookies.get(LANG_COOKIE)?.value;
  if (language === undefined) requestHeaders.delete('cookie');
  else requestHeaders.set('cookie', `${LANG_COOKIE}=${encodeURIComponent(language)}`);
}

/**
 * A language redirect with the headers of `url-shape.md` §3: a 307 depends on the
 * visitor, so it varies on what chose it. Neither is stored: a 308 follows the
 * channel's settings, and a browser that kept `/pl/x` → `/x` would loop on the
 * opposite answer once the default language's prefix is switched on (issue #3050).
 */
function languageRedirect(request: NextRequest, parsed: Extract<LocaleParse, { kind: 'redirect' }>): NextResponse {
  const response = NextResponse.redirect(new URL(parsed.location, request.url), parsed.status);
  if (parsed.varyOnLanguageInputs) {
    response.headers.set('Vary', 'Accept-Language, Cookie');
  }
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set('Vary', 'Accept-Language, Cookie');
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

/**
 * Spec 213 §4.1 — the decision of the channel's public map for this request, or
 * `null`: no map, an empty map (the step is skipped — SC-007), or no rule. Only a
 * redirect or a gone is acted on; the public map holds nothing else. A redirect
 * whose location {@link staysOnSite} refuses is no rule answer either: the request
 * goes on as if no rule had matched.
 */
function ruleDecision(
  request: NextRequest,
  map: CompiledRedirectMap | null,
  redirectRequest: RedirectRequest,
): Exclude<RedirectDecision, { kind: 'entity' }> | null {
  if (map === null || map.rules.id.length === 0) return null;
  const decision = matchRedirect(map, redirectRequest);
  if (decision === null || decision.kind === 'entity') return null;
  if (decision.kind === 'redirect' && !staysOnSite(request, decision.location)) return null;
  return decision;
}

/**
 * {@link ruleDecision} on a map recent enough for the rule. An automatic rule stops applying the
 * moment a page returns to its former address; answered from a copy read before that, it would send
 * visitors away from a live page, to an address that is gone. So the copy is checked before such a
 * rule answers, and the decision is taken again on what the backend says now.
 */
async function currentRule(
  request: NextRequest,
  channelCode: string | undefined,
  held: CompiledRedirectMap | null,
  redirectRequest: RedirectRequest,
): Promise<{ rule: ReturnType<typeof ruleDecision>; map: CompiledRedirectMap | null }> {
  const rule = ruleDecision(request, held, redirectRequest);
  if (rule?.kind !== 'redirect' || rule.automatic !== true) return { rule, map: held };
  const recent = await readRecentRedirectMap(channelCode);
  return recent === held ? { rule, map: held } : { rule: ruleDecision(request, recent, redirectRequest), map: recent };
}

/**
 * Whether a location, resolved against the request's URL the way a browser
 * resolves it, may be sent: on this origin, a path that does not start with `//`
 * (which a browser reads as another host); a path location never resolves to
 * another origin. The matcher refuses a target with a `.` or `..` segment
 * already; this holds the resolved form here too. Another origin named by an
 * absolute location is the matcher's to judge against the channel's hosts.
 */
function staysOnSite(request: NextRequest, location: string): boolean {
  let resolved: URL;
  try {
    resolved = new URL(location, request.url);
  } catch {
    return false;
  }
  // Next sends a location on this origin as its bare path (see `locationResponse`).
  if (resolved.origin === new URL(request.url).origin) return !resolved.pathname.startsWith('//');
  return !location.startsWith('/');
}

/** The language a rule is matched in: the parse's, or a language redirect's target's. */
function ruleLanguage(
  parsed: LocaleParse | null,
  languages: UrlLanguageState['languages'],
  aliases: UrlLanguageState['aliases'],
): RedirectRequest['language'] {
  if (parsed === null) return null;
  // The matcher's prefix is a path prefix: `/en`, or `''` for an unprefixed language.
  const pathPrefix = (prefix: string) => (prefix === '' ? '' : `/${prefix}`);
  if (parsed.kind === 'render') {
    return { code: parsed.languageCode, logicalPath: parsed.logicalPath, prefix: pathPrefix(parsed.prefix) };
  }
  const target = targetOf(parsed.location, languages, aliases);
  return target === null ? null : { code: target.language, logicalPath: target.logicalPath, prefix: pathPrefix(target.prefix) };
}

/** Per map read: whether any rule is scoped to a language. */
const languageRuleMaps = new WeakMap<CompiledRedirectMap, boolean>();

/**
 * Whether the map holds a language rule. Without one every answer is matched on the
 * raw path alone, whatever language the visitor would be sent to.
 */
function hasLanguageRules(map: CompiledRedirectMap | null): boolean {
  if (map === null) return false;
  let known = languageRuleMaps.get(map);
  if (known === undefined) {
    known = map.rules.language.some((language) => language !== null);
    languageRuleMaps.set(map, known);
  }
  return known;
}

/** The request header a public rule redirect varies on: the channel is read from it. */
const VARY_SALES_CHANNEL = 'X-Sales-Channel';

/**
 * A rule's answer (research R-13): a permanent redirect cached for a bounded hour
 * (an operator can change it) and varying on the channel header, a temporary one
 * — or any rule matched beside a language redirect chosen by the visitor's
 * Accept-Language or cookie, on a map that holds a language rule — never stored by
 * a shared cache, an automatic rule's kept by no cache at all (the system takes it back
 * when the page returns), and a `410` as a rewrite to `/gone` behind its internal header,
 * never indexed. Each answer given is counted for the rule.
 */
function ruleAnswer(
  request: NextRequest,
  requestHeaders: Headers,
  decision: Exclude<RedirectDecision, { kind: 'entity' }>,
  channelCode: string | undefined,
  directive: RobotsDirective | null,
  parsed: LocaleParse | null,
  map: CompiledRedirectMap | null,
): NextResponse {
  recordRedirectHit(channelCode, decision.ruleId);
  if (decision.kind === 'redirect') {
    const response = locationResponse(request, decision.location, decision.status);
    const permanent = decision.status === 301 || decision.status === 308;
    if (parsed?.kind === 'redirect' && parsed.varyOnLanguageInputs && hasLanguageRules(map)) {
      // Matched beside the target of a language redirect the visitor's Accept-Language or
      // cookie chose: another visitor's choice can meet another rule, so the answer
      // depends on the visitor, as that redirect does.
      noStore(response);
    } else if (permanent && decision.automatic !== true) {
      // The channel is read from this header; a shared cache keys on it beside the URL.
      response.headers.set('Cache-Control', 'public, max-age=3600');
      response.headers.set('Vary', VARY_SALES_CHANNEL);
    } else {
      response.headers.set('Cache-Control', 'private, no-store');
    }
    return withRobots(response, directive);
  }
  requestHeaders.set(GONE_REQUEST_HEADER, '1');
  if (parsed?.kind === 'render') {
    requestHeaders.set(LANGUAGE_REQUEST_HEADER, parsed.languageCode);
    requestHeaders.set(LANGUAGE_PREFIX_REQUEST_HEADER, parsed.prefix);
  }
  const nofollow = directive === 'nofollow' || directive === 'noindex, nofollow';
  return NextResponse.rewrite(new URL('/gone', request.url), {
    status: 410,
    headers: { [ROBOTS_RESPONSE_HEADER]: nofollow ? 'noindex, nofollow' : 'noindex' },
    request: { headers: requestHeaders },
  });
}

/**
 * Next's own trailing-slash redirect, reproduced (research R-21): `308`, the
 * location without the slash and with the query, `Refresh`, and nothing else —
 * no robots header, no cache header — because Next sent it before this function
 * ever ran. Next's router writes the location as the body.
 */
function trailingSlashAnswer(request: NextRequest, slash: TrailingSlashRedirect): NextResponse {
  const response = locationResponse(request, slash.location, slash.status);
  response.headers.set('Refresh', slash.refresh);
  return response;
}

/**
 * A redirect to `location`, resolved against the request's URL. Next's middleware
 * adapter parses a Location as an absolute URL (a bare path is `500 Invalid
 * URL`), and its router sends the visitor the path whenever the Location names
 * the origin the request arrived on — as Next's own trailing-slash redirect did.
 * Every location here is one the matcher checked (`validateTarget`) or the
 * request's own path.
 */
function locationResponse(request: NextRequest, location: string, status: number): NextResponse {
  return NextResponse.redirect(new URL(location, request.url), status);
}

/** The language, logical path, prefix and browser URL of a redirect's target, or `null`. */
function targetOf(
  location: string,
  languages: UrlLanguageState['languages'],
  aliases: UrlLanguageState['aliases'],
): { language: string; logicalPath: string; prefix: string; search: string; browserUrl: string } | null {
  const url = new URL(location, 'http://local.invalid');
  const reparsed = parseLocalePath({
    pathname: url.pathname,
    search: url.search,
    acceptLanguage: null,
    langCookie: null,
    languages,
    aliases,
  });
  if (reparsed.kind !== 'render') return null;
  return {
    language: reparsed.languageCode,
    logicalPath: stripLocalePrefix(url.pathname, { languages, aliases }),
    prefix: reparsed.prefix,
    search: url.search,
    browserUrl: `${url.pathname}${url.search}`,
  };
}

/** The cookie a signed-in customer's session rides in (`lib/session.ts`). */
const SESSION_COOKIE = 'b2b_session';

/** The channel identity, or `null` when it could not be read. Never rejects. */
async function identityOf(channelCode: string | undefined): Promise<ChannelIdentity | null> {
  const read = await readChannelIdentity(channelCode);
  return read.kind === 'value' ? read.value : null;
}

/**
 * Stamps the resolved channel on a request no proxy stamped. A proxy's value is
 * left exactly as it arrived; with nothing known, nothing is stamped and the
 * backend resolves its default as it always did.
 */
function stampChannel(
  requestHeaders: Headers,
  inbound: string | undefined,
  identity: ChannelIdentity | null,
): void {
  if (inbound !== undefined || identity === null) return;
  requestHeaders.set(SALES_CHANNEL_REQUEST_HEADER, identity.code);
}

function withRobots(response: NextResponse, directive: RobotsDirective | null): NextResponse {
  stampRobotsResponse(response.headers, directive);
  return response;
}

function unavailable(request: NextRequest, requestHeaders: Headers): NextResponse {
  requestHeaders.set(UNAVAILABLE_HEADER, '1');
  requestHeaders.set(
    UNAVAILABLE_RETRY_HEADER,
    safeRetryTarget(`${request.nextUrl.pathname}${request.nextUrl.search}`),
  );
  return NextResponse.rewrite(new URL(SERVICE_UNAVAILABLE_PATH, request.url), {
    status: 503,
    headers: {
      'Retry-After': String(RETRY_AFTER_SECONDS),
      // A 503 that a shared cache kept would outlive the outage it reports.
      'Cache-Control': 'no-store',
    },
    request: { headers: requestHeaders },
  });
}

/**
 * Everything except the build's own script and style files.
 *
 * A literal, because Next reads `config` without running this file. What is a
 * *document* among the paths it lets through is `isDocumentPath`'s to say.
 */
export const config = {
  matcher: ['/((?!_next/static).*)'],
};
