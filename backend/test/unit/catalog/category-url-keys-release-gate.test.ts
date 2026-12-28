import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { UrlAddressSource, UrlRedirectRuleReadPort } from '@endora-commerce/contracts';
import { EventBus } from '@endora-commerce/platform/events';
import { composeModules, createRootContainer, registerValues } from '@endora-commerce/platform/composition';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { generatedListCommandHooks } from '../../helpers/generated-list-command-hooks.js';
import { generatedListForms } from '../../helpers/generated-list-forms.js';
import { generatedListPolicies } from '../../helpers/generated-list-policies.js';
import { registerModule as registerCatalog } from '../../../../packages/modules/catalog/src/backend/index.js';

/**
 * Feature 214 (T061; ruling OQ-4b, plan § *Release gate*; the `rulesAtSources` amendment is issue
 * #2682) — 214's category URL keys may reach a release only with spec 213's automatic redirects for
 * categories, so that a changed key leaves a redirect while URL redirects is on. Over the composed
 * manifests and the address-source registry:
 *
 * - the `url_redirects` manifest is registered;
 * - catalog's contribution hook pushes a `category` address source that tracks moves
 *   (`tracksMoves: true`) and lists `category.url_keys.updated.v1` in `changeEvents` — a Channel or
 *   Channel × language key change emits that event alone (214 §5);
 * - `urlRedirectRuleReadPort` (from `@endora-commerce/contracts`) declares `rulesAtSources`, the read
 *   behind the redirect-shadow warning;
 * - `category-url-key-writer-ownership.test.ts` names no exception for
 *   `catalog-bulk-import.service.ts`: the categories file writes keys through the one writer (PR-4,
 *   plan § *Release gate* part 3).
 *
 * A unit test because D-198 keeps the contract and integration suites off merge requests: this is
 * the gate a merge request runs. No database, no Redis, no Meilisearch. Shipped with 213's T041b in
 * the merge request after 214's (coordinator ruling, 2026-12-18).
 */

const ROOT = resolve(fileURLToPath(import.meta.url), '../../../../..');

registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((entry) => entry.manifest.id));

/** Composes `catalog` alone with a registry that keeps what is pushed, and runs its boot hooks. */
async function contributedSources(): Promise<Array<{ source: UrlAddressSource; contributor: string }>> {
  const pushed: Array<{ source: UrlAddressSource; contributor: string }> = [];
  const container = createRootContainer();
  registerValues(container, {
    emFactory: (): EntityManager => ({}) as EntityManager,
    eventBus: new EventBus(),
    auditLogService: {},
    redis: {},
    // Names owned by modules catalog declares in `dependencies`, so every instance has them.
    assetReferenceRegistry: { register: () => {} },
    salesChannelMembershipPort: {},
    salesChannelBridgeRegistry: { register: () => {} },
    salesChannelMembershipAdmissionChecks: { register: () => {} },
    auditReferenceRegistry: { register: () => {} },
    urlAddressSourceRegistry: {
      register: (source: UrlAddressSource, contributor: string) => {
        pushed.push({ source, contributor });
      },
    },
  });
  const forms = generatedListForms(['catalog']);
  const policies = generatedListPolicies(['catalog']);
  const hooks = generatedListCommandHooks();
  const composed = composeModules([{ id: 'catalog', version: '1.0.0', registerModule: registerCatalog as never }], {
    container,
    eventBus: new EventBus(),
    log: { info: () => {}, warn: () => {}, error: () => {} },
    formRegistry: forms.registry,
    forms: forms.data,
    policyRegistry: policies.registry,
    policies: policies.data,
    commandHookRegistry: hooks.registry,
    commandHooks: hooks.data,
  });
  await composed.runBootHooks();
  return pushed;
}

describe('214 T061 — the category URL keys release gate', () => {
  it('composes with the url_redirects module registered', () => {
    expect(REGISTERED_MANIFESTS.map((entry) => entry.manifest.id)).toContain('url_redirects');
  });

  it("registers catalog's category address source: it tracks moves and listens to category.url_keys.updated.v1", async () => {
    const category = (await contributedSources()).filter((entry) => entry.source.entityType === 'category');
    expect(category, 'catalog must contribute exactly one `category` address source').toHaveLength(1);
    expect(category[0]!.contributor).toBe('catalog');
    expect(category[0]!.source.tracksMoves).toBe(true);
    expect(category[0]!.source.changeEvents).toContain('category.url_keys.updated.v1');
    expect(category[0]!.source.changeEvents).toContain('category.updated.v1');
  });

  it('declares rulesAtSources on urlRedirectRuleReadPort', () => {
    expectTypeOf<UrlRedirectRuleReadPort>().toHaveProperty('rulesAtSources');
    // The type assertion holds at type-check time; the declaration is also read here, so a run of the
    // suite alone sees it go.
    const contract = readFileSync(join(ROOT, 'packages/contracts/src/url-redirects.ts'), 'utf8');
    const port = /export interface UrlRedirectRuleReadPort \{([\s\S]*?)\n\}/.exec(contract);
    expect(port, 'UrlRedirectRuleReadPort is declared in packages/contracts/src/url-redirects.ts').not.toBeNull();
    expect(port![1]).toMatch(/\n\s+rulesAtSources\(/);
  });

  it('leaves the categories file no exception from the one key writer', () => {
    const ownership = readFileSync(join(ROOT, 'backend/test/unit/catalog/category-url-key-writer-ownership.test.ts'), 'utf8');
    expect(ownership).not.toContain('catalog-bulk-import.service.ts');
  });
});
