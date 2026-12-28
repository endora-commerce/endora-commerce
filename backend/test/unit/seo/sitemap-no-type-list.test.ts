import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { closedSets, readContractTree } from '../../../scripts/lib/contract-surface.js';

/**
 * `specs/217-sitemap-index/` FR-081 (T007a): sitemap types come from the sources modules register,
 * and from nowhere else. A type code, a contributor's event name or a contributor import in any of
 * these files is a list somebody has to keep — and spec 218's type would have to edit it. The one
 * allowed site is the admin card's label map, `seo/src/admin/lib/labels.ts`, which is copy.
 */
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const SEO = 'packages/modules/seo/src/backend';
const CONTRACT = 'packages/contracts/src/seo-sitemap.ts';

function sitemapFiles(): string[] {
  const services = readdirSync(`${repoRoot}${SEO}/services`)
    .filter((name) => /^sitemap-.*\.ts$/.test(name) && !name.endsWith('.test.ts'))
    .map((name) => `${SEO}/services/${name}`);
  const optional = [`${SEO}/workers/sitemap-worker.ts`, 'storefront/lib/seo/sitemap-proxy.ts'];
  return [...services, `${SEO}/routes.ts`, CONTRACT, ...optional.filter((path) => existsSync(repoRoot + path))];
}

/** The routes file also serves the meta editor, so only its sitemap handlers are read. */
function sourceOf(path: string): string {
  const text = readFileSync(repoRoot + path, 'utf8');
  if (!path.endsWith('/routes.ts')) return text;
  return text.split(/(?=^ {2}app\.)/m).filter((block) => /^\s*app\.[^]*?sitemap/.test(block.slice(0, 300))).join('\n');
}

describe('no list of sitemap types or change events (FR-081)', () => {
  it.each(sitemapFiles())('%s names no built-in type, contributor event or contributor package', (path) => {
    const source = sourceOf(path);
    expect(source).not.toBe('');
    expect(source.match(/(['"`])(products|categories|cms|blog)\1/g) ?? []).toEqual([]);
    expect(source.match(/['"](product|category|cms|blog)\.[a-z_.]+(\.v\d+)?['"]/g) ?? []).toEqual([]);
    expect(source.match(/@endora-commerce\/mod-[a-z-]+/g) ?? []).toEqual([]);
  });
});

describe('the open enums carry the D-302 marker', () => {
  const { sets, malformed } = closedSets(readContractTree(repoRoot));
  it.each([
    ['SitemapManifestState', ['ready', 'pending', 'none']],
    ['SitemapManifestReason', ['closed', 'noindex', 'origin_unconfigured']],
    ['SitemapHostCheck', ['ok', 'mismatch', 'unchecked']],
    ['SitemapAdminState', ['not_built', 'queued', 'building', 'built', 'failed']],
    ['SitemapAdvertised', ['yes', 'closed', 'noindex', 'origin_unconfigured']],
    ['SitemapFailureCode', ['source_missing', 'interrupted', 'redirects_unreadable', 'render_error', 'error']],
    ['SitemapHostCheckState', ['ok', 'mismatch', 'unchecked']],
  ])('%s', (alias, members) => {
    const set = [...sets.values()].find((candidate) => candidate.file === CONTRACT && candidate.alias === alias);
    expect(set?.members).toEqual(members);
    expect(set?.handling).toBeTruthy();
  });
  it('and none is malformed', () => {
    expect(malformed.filter((finding) => JSON.stringify(finding).includes(CONTRACT))).toEqual([]);
  });
});
