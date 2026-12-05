import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { StickyFormActions } from '@endora-commerce/admin-kit/components';
import { setMobileViewport } from '../setup';
import { renderWithI18n, passthroughBundle } from '../helpers/render-with-i18n';
import { adminSession, everyDeclaredModule, modulePresence, withSession } from '../helpers/render-with-session';

/**
 * Issue #2295 — the shell has one scroll container, and it is the one that scrolls.
 *
 * `StickyFormActions desktop="sticky"` (`bottom: 0`) and every `lg:sticky top-0` page bar (the
 * product editor's scope bar with its Save) stick to their **nearest scroll container**. The
 * shell used to make `<main>` that container (`overflow-auto`) while giving the layout only a
 * `min-height`, so `<main>` grew with its content and never scrolled — the document did — and
 * nothing in the page ever stuck. Measured in Chromium at 1440 × 700 on *New task*: the bar
 * sat at 981–1042 px, below the fold, instead of at the viewport's bottom edge.
 *
 * At ≥ 1024 px the layout is now exactly one viewport tall and a padding-free scroller between
 * the top bar and `<main>` takes the rest: the scroller really scrolls, and with no padding of
 * its own a sticky bar rests on the viewport's bottom edge and a sticky page bar directly under
 * the top bar. `<main>` keeps the page gutter and is no scroll container at all.
 *
 * jsdom lays nothing out, so the property is held in two halves: the shell's real DOM (which
 * element is the scroller, and that a page's sticky bar has no other scroll container on its
 * way up to it) and the kit stylesheet that sizes it. The positions themselves were measured
 * in Chromium against the running admin (see the pull request).
 */

vi.mock('../../../packages/admin-shell/src/lib/admin-actions/useAdminActions', () => ({
  useAdminActions: () => ({ actions: [], loading: false }),
}));

vi.mock('../../../packages/admin-shell/src/components/notifications/useAdminNotifications', () => ({
  useAdminNotifications: () => ({
    items: [],
    unreadCount: 0,
    loading: false,
    error: null,
    refresh: async () => {},
    markRead: async () => {},
    markAllRead: async () => {},
  }),
}));

vi.mock('../../../packages/admin-shell/src/lib/prompt-actions/api', () => ({
  getPromptCapability: vi.fn(async () => ({ status: 'disabled', bulkLimit: 0 })),
  listUnseenPromptRequests: vi.fn(async () => []),
  submitPrompt: vi.fn(),
  clarifyPrompt: vi.fn(),
  confirmPrompt: vi.fn(),
  cancelPrompt: vi.fn(),
  getPromptRequest: vi.fn(),
  markPromptRequestSeen: vi.fn(),
}));

const { AppShell } = await import('../../../packages/admin-shell/src/components/AppShell');

const repoRoot = resolve(__dirname, '../../..');
const themeCss = readFileSync(resolve(repoRoot, 'packages/admin-kit/theme.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

interface Rule {
  selector: string;
  body: string;
}

/** The innermost rules of a block of CSS, comments already stripped. */
function rulesIn(block: string): Rule[] {
  return [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1]!.trim().replace(/\s+/g, ' '),
    body: m[2]!,
  }));
}

/** The bodies of every `@media` block whose query matches `query`, braces balanced. */
function mediaBlocks(css: string, query: RegExp): string[] {
  const blocks: string[] = [];
  const opener = /@media([^{]*)\{/g;
  for (let match = opener.exec(css); match; match = opener.exec(css)) {
    let depth = 1;
    let i = opener.lastIndex;
    for (; i < css.length && depth > 0; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
    }
    if (query.test(match[1]!)) blocks.push(css.slice(opener.lastIndex, i - 1));
  }
  return blocks;
}

/** CSS with every `@media` block removed — the rules that apply at every width. */
function unconditional(css: string): string {
  let out = css;
  for (const block of mediaBlocks(css, /.*/)) out = out.replace(block, '');
  return out;
}

const desktopRules = mediaBlocks(themeCss, /^\s*screen and \(min-width:\s*1024px\)\s*$/).flatMap(rulesIn);
const baseRules = rulesIn(unconditional(themeCss));

function declarations(rules: Rule[], selector: string): string {
  return rules
    .filter((rule) => rule.selector.split(',').map((s) => s.trim()).includes(selector))
    .map((rule) => rule.body)
    .join(';');
}

function renderShell(mobile: boolean): void {
  setMobileViewport(mobile);
  renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: () => {} }}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AppShell />}>
              <Route
                index
                element={
                  <div className="b2b-page">
                    <form>
                      <StickyFormActions desktop="sticky" primary={<button type="submit">Save</button>} />
                    </form>
                  </div>
                }
              />
            </Route>
          </Routes>
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: everyDeclaredModule() }) },
    ),
    passthroughBundle('core', ['appShell.brand.text']),
  );
}

/** Classes that make an element a scroll container (Tailwind's `overflow-*` other than `visible`). */
const SCROLLING_UTILITY = /(^|\s)(?:[a-z0-9-]+:)*overflow(?:-[xy])?-(?:auto|scroll|hidden|clip)(\s|$)/;

describe('AppShell — the scroll container the page sticks to (#2295)', () => {
  it.each([
    ['desktop', false],
    ['mobile', true],
  ] as const)('on %s, puts the page inside one padding-free scroller and keeps <main> out of the way', (_label, mobile) => {
    renderShell(mobile);
    const main = document.querySelector<HTMLElement>('main.b2b-main');
    expect(main, 'the shell renders its <main> landmark').not.toBeNull();
    // `<main>` carries the page gutter; were it a scroll container too, the gutter would hold
    // every sticky bar 64 px off the viewport's edge — and it was one that never scrolled.
    expect(main!.className).not.toMatch(SCROLLING_UTILITY);
    expect(main!.parentElement).toHaveClass('b2b-main-scroller');

    // Nothing between a page's sticky bar and the scroller is a scroll container of its own.
    const bar = document.querySelector<HTMLElement>('[data-slot="sticky-form-actions"]');
    expect(bar).toHaveClass('b2b-sticky-form-actions--sticky');
    for (let el = bar!.parentElement; el && el !== main!.parentElement; el = el.parentElement) {
      expect(el.className, el.tagName).not.toMatch(SCROLLING_UTILITY);
    }
  });

  it('gives neither <main> nor the scroller an overflow or padding that would move the sticky edge', () => {
    expect(declarations(baseRules, '.b2b-main')).not.toMatch(/overflow/);
    const scroller = declarations(baseRules, '.b2b-main-scroller');
    expect(scroller).not.toMatch(/padding/);
    // The containing block of the page's unpositioned absolute boxes (an `sr-only` live region):
    // without it they are laid out against the viewport and the document scrolls the whole shell.
    expect(scroller).toMatch(/position:\s*relative/);
  });

  it('at >= 1024 px on screen, makes the layout one viewport tall so the scroller is what scrolls', () => {
    const layout = declarations(desktopRules, '.b2b-app-layout');
    expect(layout).toMatch(/height:\s*100dvh/);
    // A row that may shrink below its content: without it the row grows and the document scrolls again.
    expect(layout).toMatch(/grid-template-rows:\s*minmax\(0,\s*1fr\)/);
  });

  it('makes the scroller a scroll container only at >= 1024 px on screen', () => {
    // Below 1024 px the document scrolls. A sticky box sticks to its nearest scroll container
    // whether or not that one ever scrolls, so an `overflow` there would unstick every sticky box
    // in the page: the page-builder sheet, a `sticky bottom-0` action row (#2295 review).
    expect(declarations(baseRules, '.b2b-main-scroller')).not.toMatch(/overflow/);
    const phone = mediaBlocks(themeCss, /max-width:\s*1023px/).flatMap(rulesIn);
    expect(declarations(phone, '.b2b-main-scroller')).not.toMatch(/overflow/);
    const desktop = declarations(desktopRules, '.b2b-main-scroller');
    expect(desktop).toMatch(/overflow:\s*auto/);
    expect(desktop).toMatch(/min-height:\s*0/);
  });

  it('leaves the phone layout and print on document scrolling', () => {
    // Below 1024 px the bar is `position: fixed` and the browser's own scrolling (address-bar
    // collapse, pull to refresh) stays; a printout keeps every page of a long screen.
    const phone = mediaBlocks(themeCss, /max-width:\s*1023px/).flatMap(rulesIn);
    expect(declarations(phone, '.b2b-app-layout')).not.toMatch(/(^|[^-])height:/);
    expect(declarations(baseRules, '.b2b-app-layout')).not.toMatch(/(^|[^-])height:/);
  });
});
