import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #2295 — a sticky panel in a page is sized against the shell's scroller, not the viewport.
 *
 * From 1024 px the page scrolls in `.b2b-main-scroller`, which starts under the 3.5 rem top bar
 * and ends at the viewport's bottom (`theme.css`); below it the document scrolls, under the sticky
 * top bar. A sticky box sticks to that scroller from `lg`, so:
 *
 * - its `lg` `top-*` is measured from the bottom of the top bar — no offset has to clear the top
 *   bar there (the page-builder sheet's `top-16` did, and hung 4 rem below it); below `lg` it
 *   still has to, which is why the sheet keeps `top-16` there;
 * - a panel that scrolls on its own (`max-h-[calc(…)]`) fits the scroller, which is the viewport
 *   less the top bar: `100dvh − 3.5rem − top − 0.5rem` at most. `calc(100vh − 2rem)` panels
 *   hung 2.5 rem below the screen, their last rows out of reach while they stuck.
 *
 * jsdom lays nothing out; the measurements are in the pull request. This holds every sticky,
 * self-scrolling panel of every admin surface to the rule from its class list.
 */

const repoRoot = resolve(__dirname, '../../..');
const TOP_BAR_REM = 3.5;
const MIN_BOTTOM_GAP_REM = 0.5;
const MAX_TOP_REM = 1;

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
    .map((file) => join(dir, file));
}

const roots = [
  ...readdirSync(resolve(repoRoot, 'packages/modules'))
    .map((id) => resolve(repoRoot, 'packages/modules', id, 'src/admin'))
    .filter((dir) => {
      try {
        return readdirSync(dir).length > 0;
      } catch {
        return false;
      }
    }),
  resolve(repoRoot, 'packages/page-builder-admin/src'),
];

interface Panel {
  file: string;
  classes: string;
  topRem: number;
  maxHeight: string;
}

/** Every string literal that makes a box sticky and gives it a viewport-relative max height. */
function stickyPanels(): Panel[] {
  const panels: Panel[] = [];
  for (const file of roots.flatMap(sources)) {
    const text = readFileSync(file, 'utf8');
    for (const [, classes] of text.matchAll(/['"`]([^'"`\n]*\bsticky\b[^'"`\n]*)['"`]/g)) {
      const tokens = classes!.split(/\s+/);
      if (!tokens.some((t) => /^(?:[^:\s]+:)*sticky$/.test(t))) continue;
      const maxHeight = tokens.map((t) => /max-h-\[calc\((100d?vh)-([\d.]+)rem\)\]$/.exec(t)).find(Boolean);
      if (!maxHeight) continue;
      // The scroller scrolls from 1024 px (`lg`); below it the document does, under the sticky
      // top bar. So the offset held here is the one in force from `lg` when a box gives one.
      const top =
        tokens.map((t) => /^(?:[^:\s]+:)*lg:(?:[^:\s]+:)*top-([\d.]+)$/.exec(t)).find(Boolean) ??
        tokens.map((t) => /^(?:[^:\s]+:)*top-([\d.]+)$/.exec(t)).find(Boolean);
      panels.push({
        file: relative(repoRoot, file),
        classes: classes!,
        topRem: top ? Number(top[1]) / 4 : 0,
        maxHeight: `${maxHeight[1]}-${maxHeight[2]}rem`,
      });
    }
  }
  return panels;
}

const panels = stickyPanels();

describe('sticky self-scrolling panels fit the shell scroller (#2295)', () => {
  it('finds the panels it holds', () => {
    const files = new Set(panels.map((p) => p.file));
    for (const known of [
      'packages/page-builder-admin/src/chrome/PageBuilderEditorLayout.tsx',
      'packages/modules/catalog/src/admin/pages/CategoriesTree.tsx',
      'packages/modules/forms/src/admin/components/FieldInspector.tsx',
      'packages/modules/assets_library/src/admin/components/AssetDetailDrawer.tsx',
    ]) {
      expect(files, known).toContain(known);
    }
  });

  it.each(panels.map((p) => [`${p.file} — ${p.classes.slice(0, 60)}`, p] as const))(
    '%s',
    (_label, panel) => {
      expect(panel.maxHeight, 'sized against the dynamic viewport, like the layout').toMatch(/^100dvh-/);
      expect(panel.topRem, 'a top offset measured from under the top bar').toBeLessThanOrEqual(MAX_TOP_REM);
      const subtracted = Number(panel.maxHeight.replace(/^100dvh-|rem$/g, ''));
      expect(subtracted, 'the top bar, the top offset and a bottom gap').toBeGreaterThanOrEqual(
        TOP_BAR_REM + panel.topRem + MIN_BOTTOM_GAP_REM,
      );
    },
  );
});

describe('sticky columns measured taller than a laptop scroller scroll on their own (#2295)', () => {
  // Measured in Chromium at 1440 x 700 against the seeded demo (scroller: 644 px): the form
  // builder's field palette is 868 px and the brand page's preview column 905 px. Stuck at the
  // top of the scroller, their lower part would stay out of reach until the end of the page;
  // before #2295 they did not stick at all and scrolled with it.
  it.each([
    ['packages/modules/forms/src/admin/components/FieldPalette.tsx', 'lg'],
    ['packages/modules/cms/src/admin/pages/BrandPage.tsx', 'lg'],
  ])('%s', (file, bp) => {
    const own = panels.filter((p) => p.file === file);
    expect(own, 'its sticky column has a max height').toHaveLength(1);
    expect(own[0]!.classes).toContain(`${bp}:overflow-y-auto`);
  });
});

describe('the page builder brings its header into view within the scroller (#2295)', () => {
  it('keeps only the page gutter above it, not the height of a top bar it no longer scrolls under', () => {
    const layout = readFileSync(
      resolve(repoRoot, 'packages/page-builder-admin/src/chrome/PageBuilderEditorLayout.tsx'),
      'utf8',
    );
    expect(layout).not.toMatch(/\bscroll-mt-24\b/);
    expect(layout).toMatch(/\bscroll-mt-6\b/);
  });
});

describe('below 1024 px the document scrolls, and sticky boxes stick to it (#2295 review)', () => {
  it('keeps the page-builder sheet under the sticky top bar below 1024 px', () => {
    const layout = readFileSync(
      resolve(repoRoot, 'packages/page-builder-admin/src/chrome/PageBuilderEditorLayout.tsx'),
      'utf8',
    );
    expect(layout).toMatch(/(^|\s|')max-\[1799px\]:top-16(\s|')/);
    expect(layout).toMatch(/\blg:max-\[1799px\]:top-2\b/);
  });
});
