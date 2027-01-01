/* eslint-disable no-console -- a CI job: stdout is its interface, and the
   `read:` line, the three self-declarations and the sentence saying what a
   green does not mean are all output rather than diagnostics. */
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

import { formatMoney } from '../../lib/i18n/money';
import { tForLocale } from '../../lib/i18n/messages';
import { canonicalPath } from '../../lib/seo/route-seo';
import {
  assertAbsentPage,
  assertLanguageRedirect,
  assertServedPage,
  classifyAxeRuns,
  classifyKeyboardTraversal,
  classifyReducedMotion,
  runRefusal,
  WHAT_A_GREEN_DOES_NOT_MEAN,
  type AxeRun,
  type ConformanceFinding,
  type KeyboardStep,
  type ReducedMotionObservation,
  type ReportedViolation,
} from './assertions';
import { KNOWN_ACCESSIBILITY_VIOLATIONS } from './known-violations';
import {
  buildConformancePlan,
  expectedAlternatesOf,
  planRefusal,
  servedAt,
  servingLanguage,
  type ServingLanguage,
  type FixtureManifest,
  type PlannedPage,
  type RouteDeclaration,
} from './plan';

/**
 * `conformance:storefront` — the booted job (`specs/098-storefront-ssr-seo-a11y-suite/`
 * Phase 4; `contracts/accessibility-floor.md` §4).
 *
 * This file is **plumbing**. It collects two observations per representative
 * page — the bytes a plain `fetch` received, and an axe run in a real browser —
 * and hands them to `assertions.ts`, which is where every verdict is decided
 * and which touches neither the network nor a browser. That separation is
 * `scripts/lib/boot-gate-assert.sh`'s, for its reason: a gate whose judgement
 * can only run against a booted stack is a gate nobody can prove goes red.
 *
 * Since `specs/108-storefront-response-status/` it collects a third: the status
 * line of one **deliberately absent** URL per dynamic route type
 * (`contracts/response-status.md` §4). That one is a status and nothing else —
 * see `assertAbsentPage` for why a not-found document is asked no other
 * question.
 *
 * ## One test, deliberately
 *
 * The verdict is a reconciliation across pages — a ledger entry is stale only
 * if **no** page found it, a short fetch is only visible once every fetch is
 * done — so it is one test with one report rather than one test per page. What
 * a per-page split would buy is a prettier reporter; what it would cost is the
 * two-way half of the ledger, which is the half that makes a repair prove
 * itself.
 *
 * ## How it is run
 *
 * `scripts/conformance-storefront.sh` boots the stack and invokes it. The
 * findings are written to `test-results/conformance-findings.txt` in the
 * estate's `<kind>: <sentence>` grammar, and the shell decides the exit code
 * from them — 2 for a refusal, 1 for a finding — exactly as
 * `scripts/boot-gate.sh` does. Running `playwright test` directly against a
 * booted stack works too and answers 1 or 0.
 */

const STOREFRONT_URL = process.env['STOREFRONT_URL'] ?? 'http://127.0.0.1:3000';
const BACKEND_URL = process.env['PUBLIC_API_BASE_URL'] ?? 'http://127.0.0.1:3001';
/**
 * The checkout this run is measuring, found by walking up from the working
 * directory to the workspace file.
 *
 * `import.meta.url` is the obvious spelling and cannot be used: Playwright
 * transforms a spec to CommonJS unless the file's own syntax forces otherwise,
 * and a single `import.meta` in it produces `exports is not defined in ES
 * module scope` and **no tests at all** — measured. Walking up also keeps the
 * run inside the checkout it was invoked from, which is what issue #255 is
 * about one mechanism over.
 */
function repoRoot(): string {
  let directory = process.cwd();
  for (let up = 0; up < 8; up += 1) {
    if (existsSync(join(directory, 'pnpm-workspace.yaml'))) return directory;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error(
    'no `pnpm-workspace.yaml` above the working directory, so this run cannot tell which ' +
      'checkout it is measuring.',
  );
}

const REPO_ROOT = repoRoot();
const APP_ROOT = 'storefront/app';
const FINDINGS_FILE = resolve(REPO_ROOT, 'storefront/test-results/conformance-findings.txt');
const PREFIX = '[storefront-conformance]';

// ---------------------------------------------------------------------------
// The three inputs, read the way a real run reads them
// ---------------------------------------------------------------------------

/**
 * Every route's own `seo.ts`, as source text. `plan.ts` reads it; the reason it
 * is text and not an import is in `readSeoDeclaration`'s own doc block.
 */
function loadDeclarations(): readonly RouteDeclaration[] {
  const appDirectory = resolve(REPO_ROOT, APP_ROOT);
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'seo.ts') found.push(full);
    }
  };
  try {
    walk(appDirectory);
  } catch {
    // A tree that is not there contributes nothing; `no-declaration` is what
    // refuses over the absence, from the record rather than from this walk.
  }
  found.sort();
  return found.map((path) => ({
    source: relative(REPO_ROOT, path).split(sep).join('/'),
    text: readFileSync(path, 'utf8'),
  }));
}

/** `next build`'s own enumeration of what it built — the second author. */
function loadRouteManifest(): Record<string, string> | null {
  try {
    return JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'storefront/.next/app-path-routes-manifest.json'), 'utf8'),
    ) as Record<string, string>;
  } catch {
    return null;
  }
}

/** What the seeded platform produced, written by the fixture seed. */
function loadFixtures(): FixtureManifest | null {
  const declared = process.env['CONFORMANCE_FIXTURES'];
  try {
    return JSON.parse(
      readFileSync(
        declared !== undefined && declared.length > 0
          ? declared
          : resolve(REPO_ROOT, 'storefront/test/conformance/fixtures.json'),
        'utf8',
      ),
    ) as FixtureManifest;
  } catch {
    return null;
  }
}

/**
 * The module set the platform composed, asked of the platform itself.
 *
 * §4.4's second self-declaration. A page whose content comes from a
 * switched-off module renders without it (Principle XVII), so a reader who does
 * not know which modules were present will over-read a green.
 */
async function composedModules(): Promise<{ total: number; present: number } | null> {
  try {
    const response = await fetch(`${BACKEND_URL}/api/v1/storefront/module-presence`);
    if (!response.ok) return null;
    const body = (await response.json()) as { modules?: { id: string; present: boolean }[] };
    const modules = body.modules ?? [];
    return { total: modules.length, present: modules.filter((one) => one.present).length };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Turning a planned page into an observation
// ---------------------------------------------------------------------------

/**
 * The currency's own affix, as `Intl` renders it for this channel.
 *
 * Derived from the storefront's **own** formatter rather than from a table of
 * symbols: a page shows a price in whatever `formatMoney` produces, so that is
 * what the assertion has to look for. `formatMoney(0, …)` and then everything
 * that is not a digit, a separator or a space.
 */
function currencyAffix(currency: string, locale: string): string {
  return formatMoney(0, currency, locale)
    .replace(/[\d\s .,]/gu, '')
    .trim();
}

/**
 * The channel's URL languages, from the public channel read
 * (`specs/167-storefront-locale-path/` FR-004 — it exists so that no consumer re-derives them).
 */
async function readUrlLanguages(channelCode: string): Promise<ServingLanguage[] | string> {
  try {
    const response = await fetch(`${BACKEND_URL}/api/v1/storefront/sales-channel`, {
      headers: { 'x-sales-channel': channelCode },
    });
    if (response.status !== 200) return `the public channel read answered HTTP ${response.status}`;
    const body = (await response.json()) as { data?: { urlLanguages?: ServingLanguage[] } };
    return body.data?.urlLanguages ?? 'the public channel read carries no `urlLanguages`';
  } catch (error) {
    return `the public channel read could not be fetched: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** The path of a `Location` header, origin dropped. */
function locationPathOf(response: Response): string | null {
  const location = response.headers.get('location');
  if (location === null) return null;
  const url = new URL(location, STOREFRONT_URL);
  return `${url.pathname}${url.search}`;
}

async function fetchPage(
  page: PlannedPage,
  currency: string,
  locale: string,
  language: ServingLanguage,
  urlLanguages: readonly ServingLanguage[],
) {
  // Issue #2781 — the page is asked for where the channel serves it, `url(p, L)`. With the
  // default language prefixed, the unprefixed address is a 307 (spec 167 FR-011) and the
  // absent probes below assert that half.
  const served = servedAt(page.url, language);
  const url = `${STOREFRONT_URL}${served}`;
  const quotePhrase = tForLocale(locale)('product.requestQuote');
  let status = 0;
  let html = '';
  try {
    // A plain `fetch` executes no JavaScript, so what comes back is what a
    // crawler receives (FR-030). No browser establishes this and none may.
    //
    // `redirect: 'manual'`: a followed redirect reports wherever it landed, so a page that
    // answered 307 was measured as the page it was sent to (issue #2781). A redirect here
    // is a `non-200`, not a page.
    const response = await fetch(url, { headers: { 'accept-language': locale }, redirect: 'manual' });
    status = response.status;
    html = await response.text();
  } catch (error) {
    status = 0;
    html = error instanceof Error ? error.message : String(error);
  }
  const kind = page.subject?.kind;
  return {
    route: page.route,
    url: served,
    status,
    html,
    declaredJsonLd: page.jsonLd,
    // url-shape §8: `canonical = url(p, L)`, the prefix included when the language has one.
    expectedCanonical: servedAt(canonicalPath(page.route, { slug: page.subject?.segments }), language),
    expectedAlternates: expectedAlternatesOf(page.route, page.subject, urlLanguages),
    shopDescription: page.subject === null ? null : tForLocale(locale)('chrome.layout.description'),
    domainContent:
      kind === 'product'
        ? {
            heading: page.subject?.name ?? '',
            priceOrQuote: { currencyAffix: currencyAffix(currency, locale), quotePhrase },
          }
        : kind === 'category' || kind === 'filterLandingPage'
          ? {
              heading: page.subject?.name ?? '',
              linksProducts: true,
              productPath: servedAt('/p/', language),
            }
          : null,
  };
}

/**
 * The status line of a deliberately absent URL, and nothing else
 * (`specs/108-storefront-response-status/contracts/response-status.md` §4.1).
 *
 * `redirect: 'manual'` because a followed redirect reports the status of
 * wherever it landed: a route that answered `308` to an absent slug would be
 * indistinguishable here from one that answered `200`, and those are two
 * different defects. The body is not read at all — the assertion is the line
 * above it.
 */
async function fetchAbsent(
  path: string,
  locale: string,
): Promise<{ status: number; location: string | null }> {
  try {
    const response = await fetch(`${STOREFRONT_URL}${path}`, {
      headers: { 'accept-language': locale },
      redirect: 'manual',
    });
    return { status: response.status, location: locationPathOf(response) };
  } catch {
    return { status: 0, location: null };
  }
}

/**
 * Let a page stop moving before it is measured.
 *
 * `networkidle` plus a fixed pause: the storefront finishes hydrating and, on
 * some routes, navigates once afterwards. The pause is what stops the axe walk
 * starting inside that window.
 */
async function settle(tab: Page): Promise<void> {
  await tab.waitForLoadState('networkidle').catch(() => undefined);
  await tab.waitForTimeout(1000);
}

/** The axe pass, retried once over a navigation and never over a violation. */
async function analyseWithRetry(
  tab: Page,
): Promise<{ violations: AxeViolationShape[]; ran: number } | null> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const results = await new AxeBuilder({ page: tab })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      return {
        violations: results.violations,
        ran:
          results.violations.length +
          results.passes.length +
          results.incomplete.length +
          results.inapplicable.length,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('Execution context was destroyed')) throw error;
      await settle(tab);
    }
  }
  return null;
}

/** The shape of one axe violation, as much of it as this job reads. */
interface AxeViolationShape {
  readonly id: string;
  readonly impact?: string | null | undefined;
  readonly help?: string;
  readonly nodes: readonly { readonly target: unknown[]; readonly html: string }[];
}

/** The axe pass and the reduced-motion observation, in one page load. */
async function inspectInBrowser(
  browser: Browser,
  page: PlannedPage,
  locale: string,
  language: ServingLanguage,
): Promise<{ axe: AxeRun; motion: ReducedMotionObservation }> {
  const context = await browser.newContext({ reducedMotion: 'reduce', locale });
  const tab = await context.newPage();
  try {
    await tab.goto(`${STOREFRONT_URL}${servedAt(page.url, language)}`, { waitUntil: 'domcontentloaded' });
    await settle(tab);
    // `.claude/skills/ux-laws/SKILL.md` § 4's rules and no second statement of
    // them: the tags are the WCAG 2.2 AA scope, and which rules that is stays
    // axe's answer rather than a list kept here (FR-040).
    //
    // Retried once, and only for a navigation. axe walks the tree from Node
    // over many round trips, and a client-side navigation part-way through
    // kills the execution context under it — measured, on a cold render, in
    // `analyze()` itself. That is this plumbing failing, not the page; a page
    // that fails the retry as well reports `rulesRun: 0`, which `no-axe-rules`
    // turns into exit 2 naming it. What must never happen is the run treating
    // an unmeasured page as a clean one.
    const results = await analyseWithRetry(tab);
    const motion = await tab.evaluate(() => {
      const animating: string[] = [];
      for (const element of Array.from(document.querySelectorAll('*'))) {
        const style = getComputedStyle(element);
        if (style.animationName === 'none' || style.animationName === '') continue;
        if (style.animationDuration === '0s' || style.animationDuration === '') continue;
        animating.push(
          `${element.tagName.toLowerCase()}${element.className && typeof element.className === 'string' ? `.${element.className.split(/\s+/u)[0]}` : ''}`,
        );
      }
      return {
        matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        animating: animating.slice(0, 20),
      };
    });
    return {
      axe: {
        route: page.route,
        violations: (results?.violations ?? []).map((violation) => ({
          id: violation.id,
          impact: violation.impact ?? null,
          ...(violation.help === undefined ? {} : { help: violation.help }),
          nodes: violation.nodes.map((node) => ({
            target: node.target as (string | string[])[],
            html: node.html,
          })),
        })),
        // `null` is "axe could not be run here at all" and it must not read as
        // a page with no violations: zero rules is the `no-axe-rules` refusal.
        rulesRun: results?.ran ?? 0,
      },
      motion: {
        route: page.route,
        mediaQueryMatches: motion.matches,
        animating: motion.animating,
      },
    };
  } finally {
    await context.close();
  }
}

// ---------------------------------------------------------------------------
// The keyboard traversal of the primary path
// ---------------------------------------------------------------------------

/**
 * How many Tab presses count as "reachable by keyboard".
 *
 * Not an arbitrary bound: measured against this storefront, the primary CTA on
 * a product page sits well past a hundred stops behind the header, the
 * megamenu and the gallery, and a limit that stopped there would report a
 * control that *is* reachable as one that is not — a finding about the
 * instrument dressed as one about the page. It is generous on purpose; the
 * assertion is reachability, and *how far down the tab order a buy button
 * should be* is a design question this suite does not answer.
 */
const TAB_LIMIT = 400;

/**
 * Tab until the focused element matches, or give up.
 *
 * The keyboard and nothing else: no `click`, no `focus()`, no selector-driven
 * shortcut. That is the whole assertion — a control a selector can reach and
 * `Tab` cannot is a control a keyboard reader does not have.
 */
/**
 * Land on a page and let it hydrate before the keyboard touches it.
 *
 * `domcontentloaded` alone is not enough and the difference is not cosmetic:
 * the add-to-cart control is a client component, so Enter pressed before
 * hydration submits nothing, the cart stays empty, and the **next** step
 * reports that no checkout control was reachable — a finding about this
 * traversal's timing wearing the costume of a finding about the cart page.
 * Measured: with the wait, the same run adds the line and reaches checkout.
 */
async function land(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  // The axe pass has opened and closed a context per page before this runs, and
  // a page that is not the browser's focused tab receives no key events — every
  // `Tab` lands nowhere, `document.activeElement` stays `<body>`, and the
  // traversal reports every step of the primary path as unreachable. That is
  // the instrument failing in the one way that looks exactly like the finding
  // it exists to make, so the page is brought forward before it is typed at.
  await page.bringToFront();
}

async function tabUntil(page: Page, selector: string, limit = TAB_LIMIT): Promise<boolean> {
  for (let step = 0; step < limit; step += 1) {
    await page.keyboard.press('Tab');
    const matched = await focused(page, () =>
      page.evaluate((candidate) => {
        const active = document.activeElement;
        return active !== null && active.matches(candidate);
      }, selector),
    );
    if (matched) return true;
  }
  return false;
}

/**
 * What the keyboard actually reached, for a step that did not arrive.
 *
 * A finding that says only "not reachable" cannot be told apart from a
 * traversal that never typed at the page at all, and the two have opposite
 * repairs. So the detail carries both: how many such elements the document
 * holds, and where focus ended up.
 */
async function whatWasReached(page: Page, selector: string): Promise<string> {
  return page
    .evaluate((candidate) => {
      const active = document.activeElement;
      const name =
        active === null
          ? 'nothing'
          : `<${active.tagName.toLowerCase()}${
              active.getAttribute('href') === null
                ? ''
                : ` href="${active.getAttribute('href') ?? ''}"`
            }>`;
      return (
        `${document.querySelectorAll(candidate).length} such element(s) at ${document.location.href}` +
        ` (${document.querySelectorAll('a,button').length} focusable-ish in all); focus ended on ${name}`
      );
    }, selector)
    .catch(() => 'the page could not be asked');
}

/**
 * Ask the page about its focused element, tolerating a navigation.
 *
 * The storefront navigates on the client while the tab loop runs, and a
 * `page.evaluate` caught mid-navigation throws `Execution context was
 * destroyed` — which would end the traversal with an exception rather than a
 * verdict. That is the plumbing failing, not the page: the answer for that one
 * stop is unknown, so the loop takes it as "not this one" and carries on.
 * A control that is genuinely reachable is still reached, because the loop has
 * hundreds of stops and the storefront navigates once.
 */
async function focused(page: Page, ask: () => Promise<boolean>): Promise<boolean> {
  try {
    return await ask();
  } catch {
    await page.waitForLoadState('networkidle').catch(() => undefined);
    return false;
  }
}

async function traversePrimaryPath(
  browser: Browser,
  locale: string,
  language: ServingLanguage,
  categoryUrl: string,
  productUrl: string,
): Promise<{
  steps: KeyboardStep[];
  skipLink: { present: boolean; focusable: boolean };
}> {
  const context = await browser.newContext({ reducedMotion: 'reduce', locale });
  const page = await context.newPage();
  const steps: KeyboardStep[] = [];
  const t = tForLocale(locale);
  try {
    // Every address and every link matcher here is where the channel serves it (issue #2781):
    // spec 167 FR-020 prefixes every internal link, so the matchers stay exact.
    const home = servedAt('/', language);
    const catalog = servedAt('/catalog', language);
    const productPath = servedAt('/p/', language);
    await land(page, `${STOREFRONT_URL}${home}`);
    const present = (await page.locator('a[href^="#"]').count()) > 0;
    await page.keyboard.press('Tab');
    const focusable = await page.evaluate(() => {
      const active = document.activeElement;
      return active instanceof HTMLAnchorElement && active.getAttribute('href')?.startsWith('#') === true;
    });

    // Browse: the catalogue is reachable from the home page by keyboard.
    await land(page, `${STOREFRONT_URL}${home}`);
    steps.push(
      await hop(page, home, catalog, `a[href="${catalog}"]`, (url) => url.includes(catalog)),
    );

    // Browse → PDP, from a real category page: a product link, activated with
    // the keyboard, lands on the product.
    await land(page, `${STOREFRONT_URL}${categoryUrl}`);
    steps.push(
      await hop(page, categoryUrl, `${productPath}[slug]`, `a[href^="${productPath}"]`, (url) =>
        url.includes(productPath),
      ),
    );

    // PDP → cart, on the **seeded** product rather than on whichever one the
    // hop above happened to land on. The hop's subject is that browsing reaches
    // a product page and it has just been asserted; this step's subject is the
    // commercial control, and which controls a product page offers depends on
    // whether the platform quotes a price for that product — so a step that
    // took whatever the catalogue listed first would be measuring the seed's
    // ordering. Measured: the same traversal reported "no control reachable"
    // against a product with no price and passed against the fixture's.
    await land(page, `${STOREFRONT_URL}${productUrl}`);
    const commercial = `button:not([disabled])`;
    const reached = await tabUntilNamed(page, commercial, [
      t('product.addToCart'),
      t('product.requestQuote'),
    ]);
    steps.push({
      from: '/p/[slug]',
      to: '/cart',
      reached,
      detail: reached
        ? ''
        : `no enabled control named "${t('product.addToCart')}" or "${t('product.requestQuote')}" ` +
          `was reachable by Tab within ${TAB_LIMIT} stops ` +
          `(${await whatWasReached(page, commercial)})`,
    });
    if (reached) {
      // The control is a Next **server action**: activating it POSTs to the
      // page's own URL and the cart line appears only when that round trip
      // lands. `networkidle` alone resolves before the request has even been
      // issued — measured, and the visible consequence was the *next* step
      // reporting no checkout control on an empty cart, which is a finding
      // about this wait and not about the cart page. So the response is
      // awaited, and the waiter is registered before the keypress.
      const write = page
        .waitForResponse((response) => response.request().method() === 'POST', {
          timeout: 20_000,
        })
        .catch(() => null);
      await page.keyboard.press('Enter');
      await write;
      await page.waitForLoadState('networkidle').catch(() => undefined);
    }

    // Cart → checkout. The selector is `href*="/checkout"` rather than a
    // prefix, and that is the product's answer and not a loosening: this
    // traversal is a **guest**, and a guest's cart links to
    // `/login?next=/checkout` because checkout needs a session. The step's
    // subject is that the keyboard reaches the checkout path; whether a guest
    // may complete it is a different question and the storefront's own.
    const cart = servedAt('/cart', language);
    await land(page, `${STOREFRONT_URL}${cart}`);
    steps.push(
      await hop(page, cart, '/checkout', 'a[href*="/checkout"]', (url) =>
        url.includes('/checkout'),
      ),
    );

    return { steps, skipLink: { present, focusable } };
  } finally {
    await context.close();
  }
}

async function hop(
  page: Page,
  from: string,
  to: string,
  selector: string,
  arrived: (url: string) => boolean,
): Promise<KeyboardStep> {
  if (!(await tabUntil(page, selector))) {
    return {
      from,
      to,
      reached: false,
      detail:
        `no element matching \`${selector}\` was reachable by Tab within ${TAB_LIMIT} stops ` +
        `(${await whatWasReached(page, selector)})`,
    };
  }
  await page.keyboard.press('Enter');
  // `waitForURL` and not `waitForLoadState`: a Next `<Link>` navigates on the
  // client, so the document never reloads and a load-state wait returns before
  // the URL has moved — which reported every hop of the primary path as
  // unreachable while every one of them worked. Measured.
  await page
    .waitForURL((candidate) => arrived(candidate.toString()), { timeout: 20_000 })
    .catch(() => undefined);
  const url = page.url();
  return {
    from,
    to,
    reached: arrived(url),
    detail: arrived(url) ? '' : `Enter on the focused control led to ${url}`,
  };
}

/** Tab until the focused element matches and its accessible name is one of these. */
async function tabUntilNamed(
  page: Page,
  selector: string,
  names: readonly string[],
  limit = TAB_LIMIT,
): Promise<boolean> {
  for (let step = 0; step < limit; step += 1) {
    await page.keyboard.press('Tab');
    const matched = await focused(page, () =>
      page.evaluate(
        ({ candidate, wanted }) => {
          const active = document.activeElement;
          if (active === null || !active.matches(candidate)) return false;
          const label = (active.getAttribute('aria-label') ?? active.textContent ?? '')
            .replace(/\s+/gu, ' ')
            .trim()
            .toLowerCase();
          return wanted.some((one) => label.includes(one.toLowerCase()));
        },
        { candidate: selector, wanted: [...names] },
      ),
    );
    if (matched) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

function report(lines: readonly string[]): void {
  mkdirSync(dirname(FINDINGS_FILE), { recursive: true });
  writeFileSync(FINDINGS_FILE, lines.length === 0 ? '' : `${lines.join('\n')}\n`, 'utf8');
}

function refuse(kind: string, message: string): never {
  report([`refusal ${kind}: ${message}`]);
  console.error(`${PREFIX} ${message}; refusing to report a vacuous pass`);
  throw new Error(`${PREFIX} refusal ${kind}`);
}

test('the storefront serves what it declares, and meets the accessibility floor', async ({
  browser,
}) => {
  test.setTimeout(15 * 60 * 1000);

  const declarations = loadDeclarations();
  const manifest = loadRouteManifest();
  const fixtures = loadFixtures();
  const plan = buildConformancePlan({ appRoot: APP_ROOT, declarations, manifest, fixtures });

  const planned = planRefusal(plan);
  if (planned !== null) refuse(planned.kind, planned.message);
  if (fixtures === null) {
    refuse(
      'no-subject',
      'no fixture manifest was written. `scripts/conformance/seed-storefront-fixtures.ts` is what ' +
        'produces it, and without it every dynamic route type has no subject',
    );
  }

  const locale = fixtures.channel.language;
  const currency = fixtures.channel.currency;

  const urlLanguages = await readUrlLanguages(fixtures.channel.code);
  if (typeof urlLanguages === 'string') refuse('no-channel-languages', urlLanguages);
  const serving = servingLanguage(urlLanguages, locale);
  if ('refusal' in serving) refuse('channel-language-mismatch', serving.refusal);
  const language = serving.language;

  const findings: ConformanceFinding[] = [];
  const axeRuns: AxeRun[] = [];
  const motion: ReducedMotionObservation[] = [];
  const reported: ReportedViolation[] = [];
  let fetched = 0;
  let ok = 0;

  for (const page of plan.pages) {
    const served = await fetchPage(page, currency, locale, language, urlLanguages);
    fetched += 1;
    if (served.status === 200) ok += 1;
    findings.push(...assertServedPage(served));
    // An error page is not a subject for an accessibility assertion either, so
    // the browser half is skipped for it — and `short-fetch` / `no-axe-rules`
    // are computed over the pages that were actually inspected.
    if (served.status !== 200) continue;
    const inspected = await inspectInBrowser(browser, page, locale, language);
    axeRuns.push(inspected.axe);
    motion.push(inspected.motion);
  }

  // The second half of the page set: one deliberately absent URL per dynamic
  // route type, asserted at 404 and at nothing else. It is a separate loop
  // rather than a branch inside the one above because an absent URL has no
  // subject, no canonical and no accessibility question — see `assertAbsentPage`.
  let absentIssued = 0;
  for (const probe of plan.absent) {
    // Issue #2781 — with the default language prefixed, two steps, and the suite keeps both:
    // the unprefixed address is a 307 to the prefixed one (spec 167 FR-011), and the prefixed
    // one is the 404 (url-shape §7). With it off, the unprefixed address is the page's own.
    const target = servedAt(probe.url, language);
    if (target !== probe.url) {
      const unprefixed = await fetchAbsent(probe.url, locale);
      findings.push(
        ...assertLanguageRedirect({ route: probe.route, url: probe.url, expected: target, ...unprefixed }),
      );
    }
    const { status } = await fetchAbsent(target, locale);
    absentIssued += 1;
    findings.push(...assertAbsentPage({ route: probe.route, url: target, status }));
  }

  const runtime = runRefusal({
    planned: plan.pages.length,
    fetched,
    ok,
    axeRuns,
    absentPlanned: plan.absent.length,
    absentIssued,
  });
  if (runtime !== null) refuse(runtime.kind, runtime.message);

  const axe = classifyAxeRuns(axeRuns, KNOWN_ACCESSIBILITY_VIOLATIONS);
  findings.push(...axe.findings);
  reported.push(...axe.reported);
  findings.push(...classifyReducedMotion(motion));

  const categoryPage = plan.pages.find((one) => one.subject?.kind === 'category');
  const productPage = plan.pages.find((one) => one.subject?.kind === 'product');
  const traversal = await traversePrimaryPath(
    browser,
    locale,
    language,
    servedAt(categoryPage?.url ?? '/catalog', language),
    servedAt(productPage?.url ?? '/catalog', language),
  );
  findings.push(...classifyKeyboardTraversal(traversal.steps, traversal.skipLink));

  // §4.4 — the three facts that bound the verdict, printed rather than left to
  // a reader who does not know them.
  const modules = await composedModules();
  console.log(
    `${PREFIX} read: pages=${plan.pages.length}/${plan.declarationCount} ` +
      `channel=${fixtures.channel.code} language=${locale} ` +
      `url-prefix=${language.prefixed ? `/${language.prefix}` : 'none'} ` +
      `modules=${modules === null ? 'unknown' : `${modules.present}/${modules.total}`} ` +
      `assertions=${plan.pages.length} axe-rules=${axeRuns[0]?.rulesRun ?? 0} ` +
      // `response-status.md` §4.5. A green run that probed four absences and one
      // that probed none read identically without it.
      `absent=${absentIssued}/${plan.absent.length} ` +
      `sources=next-manifest:${plan.coverage.covered}/${plan.coverage.expected}`,
  );
  console.log(
    `${PREFIX} axe-violations=${axe.total} failing=${axe.findings.length} ` +
      `reported=${reported.length} ledgered=${KNOWN_ACCESSIBILITY_VIOLATIONS.length} ` +
      `excluded=${plan.excluded.length} findings=${findings.length}`,
  );
  for (const one of plan.excluded) {
    console.log(`${PREFIX} excluded ${one.route}: ${one.reason}`);
  }
  for (const one of reported) {
    console.log(`${PREFIX} reported ${one.route} ${one.rule} (${one.impact}) ${one.target}`);
  }
  console.log(`\n${WHAT_A_GREEN_DOES_NOT_MEAN}\n`);

  report(findings.map((finding) => `${finding.kind} [${finding.route}]: ${finding.detail}`));
  for (const finding of findings) {
    console.error(`${PREFIX} ${finding.kind} [${finding.route}]: ${finding.detail}`);
  }
  expect(findings.map((finding) => `${finding.kind} [${finding.route}]`)).toEqual([]);
});
