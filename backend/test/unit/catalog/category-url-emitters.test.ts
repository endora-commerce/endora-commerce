import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Feature 214 (T033; FR-011; research R-6; review N5) — no storefront or page-builder component
 * composes a category URL of its own. A category address is the resolve's `paths`, or
 * `categoryLogicalPath` (of a read's `urlKey`) / `categoryPath` from `@endora-commerce/contracts` — the only
 * composers, which encode the key and which the backend uses for the same address.
 *
 * Forbidden: a template literal or a string concatenation that builds `/c/<expression>`, and a
 * string literal `'/c/<key>'`, under the roots below. Allowed, each for its reason:
 */
const EXCEPTIONS: Record<string, string> = {
  // A link an editor stored names the category by its Global key, which answers everywhere
  // (a 308 to the effective key where a narrower key exists).
  'packages/cms-components/src/utils/link-href.ts': 'stored link: Global key',
  'packages/cms-components/src/components/button-link.ts': 'stored link: Global key',
  // An e-mail is read outside any channel and language: the Global key is the one that answers.
  'packages/page-builder-admin/src/email/EmailEditorPane.tsx': 'e-mail link: Global key',
  // The reference theme's literal demo links name Global keys of the demo catalogue.
  'storefront/components/Footer.tsx': 'demo links: Global keys',
};

// The roots span the storefront and two packages, so the guard lives in the backend's unit
// tests, which run in the checkout. A storefront scaffolded from the published packages carries
// its own test directory but not the packages, so a copy there could not read them.
const REPO = resolve(import.meta.dirname, '../../../..');
const ROOTS = ['storefront/app', 'storefront/components', 'packages/cms-components/src/components', 'packages/page-builder-admin/src'];

const COMPOSED = [
  /`\/c\/\$\{/, // `/c/${…}`
  /['"]\/c\/['"]\s*\+/, // '/c/' + …
  /\$\{[^}]*\}\/c\/\$\{/, // `${prefix}/c/${…}`
];
const LITERAL = /['"`]\/c\/[a-z0-9][^'"`${}\s]*['"`]/i; // '/c/fasteners'

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) out.push(path);
  }
  return out;
}

/** Lines that are not comments — a doc comment may describe the URL shape. */
function codeLines(text: string): Array<[number, string]> {
  const out: Array<[number, string]> = [];
  let inBlock = false;
  text.split('\n').forEach((line, index) => {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed.includes('*/')) inBlock = false;
      return;
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlock = true;
      return;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
    out.push([index + 1, line]);
  });
  return out;
}

function offenders(): string[] {
  const found: string[] = [];
  for (const root of ROOTS) {
    for (const file of sources(resolve(REPO, root))) {
      const rel = relative(REPO, file);
      if (rel in EXCEPTIONS) continue;
      for (const [line, text] of codeLines(readFileSync(file, 'utf8'))) {
        if (COMPOSED.some((pattern) => pattern.test(text)) || LITERAL.test(text)) found.push(`${rel}:${line}: ${text.trim()}`);
      }
    }
  }
  return found;
}

describe('category URL emitters (feature 214, T033)', () => {
  it('no component composes /c/<key> of its own', () => {
    expect(offenders()).toEqual([]);
  });

  it('every exception still exists and still composes a category link (a stale exception is removed)', () => {
    for (const rel of Object.keys(EXCEPTIONS)) {
      const text = readFileSync(resolve(REPO, rel), 'utf8');
      const composes = codeLines(text).some(([, line]) => COMPOSED.some((pattern) => pattern.test(line)) || LITERAL.test(line) || /\/\$\{[^}]*'p' : 'c'\}\//.test(line));
      expect(composes, rel).toBe(true);
    }
  });

  it('the guard sees what it forbids', () => {
    const probe = (line: string): boolean => COMPOSED.some((pattern) => pattern.test(line)) || LITERAL.test(line);
    expect(probe('href: `/c/${c.slug}`,')).toBe(true);
    expect(probe("href={'/c/' + node.slug}")).toBe(true);
    expect(probe('<a href="/c/fasteners">')).toBe(true);
    expect(probe('href: categoryLogicalPath(node.urlKey),')).toBe(false);
    expect(probe("route: '/c/[slug]',")).toBe(false);
  });
});
