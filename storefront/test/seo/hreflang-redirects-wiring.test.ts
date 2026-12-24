import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Issue #3041 — every page that writes `hreflang` alternates passes them through
 * `withoutRedirectedAlternates` (`lib/seo/hreflang-redirects.ts`), directly or through
 * `localizedAlternates`, which does. A page added later with its own alternates and neither is a
 * page whose head can name an address a redirect rule covers; this test names it.
 */

const APP = join(__dirname, '../../app');

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pages(path);
    return name === 'page.tsx' ? [path] : [];
  });
}

/**
 * A page whose metadata carries language alternates: an `alternates` object with `languages` of its
 * own, or spread from `localizedAlternates`.
 */
function writesLanguages(source: string): boolean {
  return /alternates/.test(source) && (/\blanguages\b/.test(source) || /\blocalizedAlternates\b/.test(source));
}

function filters(source: string): boolean {
  return /\bwithoutRedirectedAlternates\b/.test(source) || /\blocalizedAlternates\b/.test(source);
}

describe('hreflang alternates pass the redirect filter', () => {
  const all = pages(APP);

  it('finds the pages it holds', () => {
    const names = all.filter((path) => writesLanguages(readFileSync(path, 'utf8'))).map((path) => relative(APP, path));
    for (const expected of [
      'page.tsx',
      'kontakt/page.tsx',
      '(catalog)/catalog/page.tsx',
      '(catalog)/c/[slug]/page.tsx',
      '(catalog)/c/[slug]/[landing]/page.tsx',
      '(catalog)/p/[slug]/page.tsx',
      '(content)/[...slug]/page.tsx',
      'blog/[[...slug]]/page.tsx',
    ]) {
      expect(names).toContain(expected);
    }
  });

  it.each(all.map((path) => [relative(APP, path), path] as const))('%s', (_name, path) => {
    const source = readFileSync(path, 'utf8');
    if (!writesLanguages(source)) return;
    expect(filters(source)).toBe(true);
  });

  it('localizedAlternates filters what it returns', () => {
    const source = readFileSync(join(__dirname, '../../lib/i18n/navigation.ts'), 'utf8');
    const body = source.slice(source.indexOf('export async function localizedAlternates'));
    expect(body).toMatch(/withoutRedirectedAlternates\(/);
  });
});
