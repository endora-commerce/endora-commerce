import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `specs/208-quote-line-editing/` T029, FR-035 (S3) — the FR-035 canary's reader inventory.
 *
 * An `accessory` link is admin-only. Every non-admin reader of `product_links` must filter through the
 * public-kind allow-list, so the set of source files that read the table is pinned here: a **new** reader
 * (a feed, a search document, a storefront strip) fails this test until its author has decided whether it
 * may see `accessory` rows and added the file below deliberately. The one consumer of accessory rows
 * outside `catalog` is `quote_requests`' suggestions service, through the catalogue read port.
 */
const root = join(import.meta.dirname, '..', '..', '..', '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'migrations') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

const all = [...sources(join(root, 'packages')), ...sources(join(root, 'backend', 'src'))].filter((f) => !f.includes('/packages/contracts/'));
const rel = (files: string[]) => files.map((f) => relative(root, f)).sort();
const reading = (pattern: RegExp) => rel(all.filter((f) => pattern.test(readFileSync(f, 'utf8'))));

describe('accessory links — the readers of product_links are a closed, reviewed set (FR-035)', () => {
  it('only catalog code queries the ProductLink entity or the product_links table', () => {
    expect(reading(/\.(find|findOne|findAndCount|count|nativeDelete|nativeUpdate)\(\s*ProductLink\b|(from|into|update)\s+"product_links"/)).toEqual([
      'packages/modules/catalog/src/backend/services/catalog-admin.service.ts',
      'packages/modules/catalog/src/backend/services/catalog-product-read.service.ts',
      'packages/modules/catalog/src/backend/services/product-link.service.ts',
    ]);
  });

  it('listAccessoryLinksBySourceIds is called by quote_requests only', () => {
    const callers = reading(/\.listAccessoryLinksBySourceIds\(/);
    expect(callers).toEqual(['packages/modules/quote_requests/src/backend/services/accessory-suggestions.ts']);
  });

  it('no module outside catalog and quote_requests names the accessory kind in code', () => {
    const named = reading(/['"]accessory['"]/).filter(
      (f) => !f.startsWith('packages/modules/catalog/') && !f.startsWith('packages/modules/quote_requests/'),
    );
    expect(named).toEqual([]);
  });

  it('the readers that the storefront, search, feeds and cart upsells use do not touch accessory rows', () => {
    for (const dir of ['search', 'product_feed', 'carts']) {
      const base = join(root, 'packages', 'modules', dir);
      let found: string[] = [];
      try {
        found = rel(sources(base).filter((f) => /accessory/i.test(readFileSync(f, 'utf8'))));
      } catch {
        continue; // the module is not part of this checkout
      }
      expect(found, `module ${dir}`).toEqual([]);
    }
  });
});
