import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Feature 214 (T016; research R-7, the `url-key-writer-ownership.test.ts` precedent) —
 * `CategoryUrlKeyService` is the **one** writer of `category_url_keys` and of `categories.slug`,
 * and the migration and the upgrade announcer are the only writers of
 * `category_upgrade_slug_renames` — apart from the former-spelling Command, which flips the
 * legacy-redirect flag of a row and never creates or deletes one.
 *
 * Walks `packages/modules/* /src` (tests excluded) and fails when a file other than the owner writes
 * one of the stores — SQL (`insert into` / `update` / `delete from` the tables, `update categories
 * set … slug`) or ORM (`create(CategoryUrlKey …`, `<category>.slug = …`, `create(Category, { … slug
 * … })`) — unless it is excepted below **by path**, with its reason. Prints its read line and fails
 * on an empty population.
 */

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../../..');
const MODULES = join(ROOT, 'packages/modules');
const OWNER = 'packages/modules/catalog/src/backend/services/category-url-key.service.ts';
const MIGRATION = 'packages/modules/catalog/src/migrations/20261217T205641_catalog_category_url_keys.ts';
const ANNOUNCER = 'packages/modules/catalog/src/backend/workers/category-upgrade-announce-worker.ts';

/** Files that write the key stores and are not the writer — each with its reason. */
const KEY_EXCEPTIONS: Record<string, string> = {
  [MIGRATION]:
    'the upgrade data step (research R-8) runs once inside the migration transaction, before any Command Bus exists — plan.md § Complexity Tracking (Constitution XIII)',
  'packages/modules/catalog/src/backend/demo/': 'development fixture data seeded by the demo composition, never a request or a worker',
  'packages/modules/catalog/src/backend/services/catalog-bulk-import.service.ts':
    'the categories file still assigns a new category its slug until it is routed through the writer in PR-4 (T048–T050)',
};

/** Files that write the rename record — the migration creates its rows, the announcer marks them announced. */
const RECORD_EXCEPTIONS: Record<string, string> = {
  [MIGRATION]: 'creates the rows; nothing else ever does',
  [ANNOUNCER]: 'sets announcing_at / announced_at only (research R-22)',
  'packages/modules/catalog/src/backend/commands/category.commands.ts':
    'category.former_spelling.disable and its undo flip legacy_redirect / legacy_redirect_disabled_at and keep the revert record in legacy_redirect_revert only (ruling OQ-5, admin-api §3a, audit-state §4)',
};

const KEY_WRITES: ReadonlyArray<[string, RegExp]> = [
  ['sql:category_url_keys', /\b(insert\s+into|update|delete\s+from)\s+"?category_url_keys"?/i],
  ['sql:categories.slug', /update\s+"?categories"?\s+set\b[^;`]*\bslug\b/i],
  ['orm:create key row', /\.create\(\s*CategoryUrlKey\b/],
  ['orm:category.slug =', /\b(category|categories?\[\w+\]|cat|c|row|root|created|node)\.slug\s*=(?!=)/],
  ['orm:create(Category, { slug })', /\.create\(\s*Category\s*,\s*\{[^}]*\bslug\b/],
];

const RECORD_WRITES: ReadonlyArray<[string, RegExp]> = [
  ['sql:category_upgrade_slug_renames', /\b(insert\s+into|update|delete\s+from)\s+"?category_upgrade_slug_renames"?/i],
  ['orm:create record row', /\.create\(\s*CategoryUpgradeSlugRename\b/],
  ['orm:remove record row', /\b(remove|nativeDelete|nativeUpdate)\(\s*CategoryUpgradeSlugRename\b/],
  ['orm:record field =', /\.(legacyRedirect|legacyRedirectDisabledAt|legacyRedirectRevert|announcingAt|announcedAt|oldSlug|newSlug|renamedAt)\s*=(?!=)/],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === 'node_modules' || name === 'dist') continue;
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

const excepted = (file: string, exceptions: Record<string, string>): boolean =>
  Object.keys(exceptions).some((prefix) => (prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix));

describe('214 T016 — CategoryUrlKeyService is the one category URL-key writer', () => {
  const files = readdirSync(MODULES)
    .map((id) => join(MODULES, id, 'src'))
    .filter((dir) => {
      try {
        return statSync(dir).isDirectory();
      } catch {
        return false;
      }
    })
    .flatMap((dir) => walk(dir));
  const keySites: Array<{ file: string; kind: string }> = [];
  const recordSites: Array<{ file: string; kind: string }> = [];
  for (const path of files) {
    const text = readFileSync(path, 'utf8');
    const file = relative(ROOT, path);
    for (const [kind, pattern] of KEY_WRITES) if (pattern.test(text)) keySites.push({ file, kind });
    for (const [kind, pattern] of RECORD_WRITES) if (pattern.test(text)) recordSites.push({ file, kind });
  }
  console.log(`[category-url-key-writer-ownership] read: files=${files.length} keySites=${keySites.length} recordSites=${recordSites.length}`);

  it('reads a population', () => {
    expect(files.length).toBeGreaterThan(0);
    expect(keySites.some((site) => site.file === OWNER)).toBe(true);
    expect(keySites.some((site) => site.file === MIGRATION)).toBe(true);
    expect(recordSites.some((site) => site.file === MIGRATION)).toBe(true);
    expect(recordSites.some((site) => site.file === ANNOUNCER)).toBe(true);
    expect(recordSites.some((site) => site.file.endsWith('category.commands.ts'))).toBe(true);
  });

  it('no file but the writer (and the excepted paths) writes category_url_keys or categories.slug', () => {
    expect(keySites.filter((site) => site.file !== OWNER && !excepted(site.file, KEY_EXCEPTIONS))).toEqual([]);
  });

  it('no file but the migration and the announcer writes category_upgrade_slug_renames', () => {
    expect(recordSites.filter((site) => !excepted(site.file, RECORD_EXCEPTIONS))).toEqual([]);
  });

  it('every exception names a file that exists', () => {
    for (const path of [...Object.keys(KEY_EXCEPTIONS), ...Object.keys(RECORD_EXCEPTIONS)]) {
      expect(statSync(join(ROOT, path)), path).toBeTruthy();
    }
  });
});
