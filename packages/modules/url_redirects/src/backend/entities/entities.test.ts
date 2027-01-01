import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
// The composition's own array, so the census cannot go stale while the module grows an entity.
import { entities } from '../index.js';

/**
 * `specs/213-url-redirects/` T015 (the half that needs no database) — every `url_redirects`
 * entity is `@GlobalEntity()` (research R-14): rules are channel-scoped configuration matched
 * before any session or organisation is known, and the log, runs, states and known addresses are
 * operational records of the same channel-level kind. The constraints themselves are asserted
 * against the migrated schema in `backend/test/integration/url_redirects/schema.test.ts`.
 */

const ENTITY_DIR = dirname(fileURLToPath(import.meta.url));

const ENTITIES: ReadonlyArray<[className: string, fileName: string, tableName: string]> = [
  ['UrlRedirectRule', 'url-redirect-rule.entity.ts', 'url_redirect_rules'],
  ['UrlRedirectChannelState', 'url-redirect-channel-state.entity.ts', 'url_redirect_channel_states'],
  ['UrlRedirectImport', 'url-redirect-import.entity.ts', 'url_redirect_imports'],
  ['UrlRedirectNotFoundPath', 'url-redirect-not-found-path.entity.ts', 'url_redirect_not_found_paths'],
  ['UrlRedirectTestRun', 'url-redirect-test-run.entity.ts', 'url_redirect_test_runs'],
  ['UrlRedirectTestResult', 'url-redirect-test-result.entity.ts', 'url_redirect_test_results'],
  ['UrlRedirectKnownAddress', 'url-redirect-known-address.entity.ts', 'url_redirect_known_addresses'],
  // Owner ruling OD-1 (data-model.md §5b): one row per bulk delete, holding what its undo restores.
  ['UrlRedirectOperation', 'url-redirect-operation.entity.ts', 'url_redirect_operations'],
];

const CLASSIFICATION_DECORATORS = ['OrgScoped', 'CustomerScoped', 'GlobalEntity', 'TransitivelyScoped', 'RuleScoped'];

describe('url_redirects entities (213 T015)', () => {
  it('publishes the eight entities of data-model.md §1–§5b', () => {
    expect(entities.map((cls) => cls.name).sort()).toEqual(ENTITIES.map(([className]) => className).sort());
  });

  it.each(ENTITIES)('%s is @GlobalEntity() on its table and nothing else', (_className, fileName, tableName) => {
    const source = readFileSync(join(ENTITY_DIR, fileName), 'utf8');
    const applied = CLASSIFICATION_DECORATORS.filter((name) => new RegExp(`^@${name}\\(`, 'm').test(source));
    expect(applied).toEqual(['GlobalEntity']);
    expect(source).toContain(`tableName: '${tableName}'`);
    expect(source).not.toMatch(/organizationId|organization_id|customerAccountId|customer_account_id/);
  });
});
