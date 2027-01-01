import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AuditReferenceRegistryPort, AuditReferenceResolver } from '@endora-commerce/contracts';
import { registerCatalogAuditReferences } from './audit-references.js';

/**
 * Issue #2602 — the recent-activity card names a product through this resolver. Asked with
 * the reader's language, the name is in that language (exact tag, then the same primary
 * language, then English, then any value, then the SKU). Asked without one, the order the card
 * has always used stands.
 */

const PRODUCT = '00000000-0000-4000-8000-000000000001';

function resolverFor(rows: Array<{ id: string; sku: string; name: unknown }>): AuditReferenceResolver {
  let captured: AuditReferenceResolver | undefined;
  const registry = {
    register: (resolver: AuditReferenceResolver) => {
      captured = resolver;
    },
  } as unknown as AuditReferenceRegistryPort;
  registerCatalogAuditReferences(registry, () => ({ find: async () => rows }) as unknown as EntityManager);
  return captured!;
}

describe('catalog product audit references in the reader`s language (issue #2602)', () => {
  it('names a product in German for a German reader', async () => {
    const resolver = resolverFor([{ id: PRODUCT, sku: 'SKU-1', name: { 'de-DE': 'Schraube', 'en-US': 'Screw', pl: 'Śruba' } }]);
    const [row] = await resolver.resolve([PRODUCT], 'de');
    expect(row!.label).toBe('Schraube');
  });

  it('shows a name in another language before the SKU', async () => {
    const resolver = resolverFor([{ id: PRODUCT, sku: 'SKU-1', name: { 'pl-PL': 'Śruba' } }]);
    const [row] = await resolver.resolve([PRODUCT], 'de');
    expect(row!.label).toBe('Śruba');
  });

  it('falls back to the SKU when no name is stored', async () => {
    const resolver = resolverFor([{ id: PRODUCT, sku: 'SKU-1', name: {} }]);
    const [row] = await resolver.resolve([PRODUCT], 'de');
    expect(row!.label).toBe('SKU-1');
  });

  it('keeps the order it has always used without a language', async () => {
    const resolver = resolverFor([{ id: PRODUCT, sku: 'SKU-1', name: { 'en-US': 'Screw US', en: 'Screw', pl: 'Śruba' } }]);
    const [row] = await resolver.resolve([PRODUCT]);
    expect(row!.label).toBe('Screw');
  });
});
