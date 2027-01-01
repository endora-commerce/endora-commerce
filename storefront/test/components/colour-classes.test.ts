import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #2907 — two ways of writing a colour that look right in the source and are not on the page:
 *
 * - `text-[--ink-400]` is Tailwind 3's shorthand. Tailwind 4 writes it out as `color: --ink-400`,
 *   which is no colour, and the browser drops it.
 * - white text on `--ink-900`, which is near-black in light mode and near-white in dark mode.
 *
 * Issue #2914 — `text-accent` is for the soft accent background, which stays light in dark mode.
 * On a page surface the accent as text is `text-accent-text`.
 */
const ROOT = resolve(__dirname, '../..');
const FILES = globSync(['app/**/*.{ts,tsx,css}', 'components/**/*.{ts,tsx,css}', 'lib/**/*.{ts,tsx}'], { cwd: ROOT });

const bareVariables = (source: string): string[] => source.match(/(?<![\w-])[\w-]+-\[--[\w-]+\]/g) ?? [];

const WHITE = /(?<![\w:-])text-(?:white|\[#f\w+\])(?![\w/-])/;
const FLIPPING = /(?<![\w:-])bg-(?:\[(?:color:)?var\(--ink-[789]00\)\]|fg(?:-soft)?(?![\w-]))/;
/** One class list, or one `@apply`, at a time. */
const whiteOnFlipping = (source: string): string[] =>
  source.split(/["'`;\n]/).filter((classes) => WHITE.test(classes) && FLIPPING.test(classes));

const SOFT_ACCENT = /(?<![\w-])bg-(?:accent-soft|\[(?:color:)?var\(--brand-(?:50|100)\)\])(?![\w/-])/;
/** `.b2b-account__link` names its own dark colour (issue #1178). */
const accentOnSurface = (source: string): string[] =>
  source
    .split(/["'`;\n]/)
    .filter((classes) => /(?<![\w-])text-accent(?:-hover)?(?![\w-])/.test(classes))
    .filter((classes) => !SOFT_ACCENT.test(classes) && !classes.includes('dark:text-') && classes.includes(' '));

const found = (find: (source: string) => string[]): string[] =>
  FILES.flatMap((file) => find(readFileSync(resolve(ROOT, file), 'utf8')).map((hit) => `${file}: ${hit.trim()}`));

describe('storefront colour classes give the colour they name (#2907)', () => {
  it('reads the storefront', () => {
    expect(FILES.length).toBeGreaterThan(200);
  });

  it('names no bare variable: use a token such as `text-subtle`, or `text-[var(--x)]`', () => {
    expect(found(bareVariables)).toEqual([]);
  });

  it('puts no white text on a background that turns light in dark mode: use `text-surface`', () => {
    expect(found(whiteOnFlipping)).toEqual([]);
  });

  it('puts `text-accent` on the soft accent background only: elsewhere use `text-accent-text`', () => {
    expect(found(accentOnSurface)).toEqual([]);
  });

  it.each(['font-medium text-accent', 'text-fg hover:text-accent', 'bg-surface text-accent'])('would refuse `%s`', (names) => {
    expect(accentOnSurface(`<a className="${names}">`)).toHaveLength(1);
  });

  it.each(['bg-accent-soft text-accent', 'font-medium text-accent-text'])('leaves `%s` alone', (names) => {
    expect(accentOnSurface(`<a className="${names}">`)).toEqual([]);
  });

  it.each(['text-[--ink-400]', 'hover:bg-[--surface-alt]', 'border-[--line]'])('would refuse `%s`', (name) => {
    expect(bareVariables(`className="px-2 ${name} py-1"`)).toHaveLength(1);
  });

  it.each(['text-[var(--ink-400)]', 'text-[color:var(--ink-400)]', 'text-subtle'])('leaves `%s` alone', (name) => {
    expect(bareVariables(`className="px-2 ${name} py-1"`)).toEqual([]);
  });

  it.each(['bg-[color:var(--ink-900)] text-white', 'bg-[var(--ink-900)] p-2 text-[#f4f4f5]', 'text-white bg-fg'])('would refuse `%s`', (names) => {
    expect(whiteOnFlipping(`<a className="${names}">`)).toHaveLength(1);
  });

  it.each(['bg-[color:var(--ink-900)] text-surface', 'bg-accent text-white', 'bg-white text-[color:var(--ink-900)]'])('leaves `%s` alone', (names) => {
    expect(whiteOnFlipping(`<a className="${names}">`)).toEqual([]);
  });
});
