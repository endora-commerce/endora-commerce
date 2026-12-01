import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  integrationWritableField,
  type CreateProductRequest,
  type ProductScopedWriteCell,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { createCatalogProductCommandPort } from './catalog-command-ports.js';
import { assertIntegrationCells, firstDuplicateCell } from './scoped-values-import.js';
import { CatalogAdminService, type CatalogEventBus } from './catalog-admin.service.js';
import type { CatalogAttributeReadService, CatalogAttributeView } from './catalog-attribute-read.service.js';

/**
 * Feature 174 (T083; `contracts/pim-locale-mapping.md` §4, R13a) — the pieces of the connector
 * write (`catalogProductCommandPort.applyScopedValues`) that need no database: the allowlist and
 * the call-level refusals (cap, duplicates) raised before any Command runs. The writes themselves
 * are `[PG]`: `backend/test/contract/catalog/scope-write-port-v2.test.ts`.
 */
const C1 = '00000000-0000-4000-8000-0000000000c1';
const ITEM = '00000000-0000-4000-8000-0000000000a1';

describe('integrationWritableField (R13a)', () => {
  it('accepts the allowlist', () => {
    for (const field of [
      'name',
      'description',
      'urlKey',
      'status',
      'window',
      'attribute:colour',
      `gallery:${ITEM}:altText`,
      `attachment:${ITEM}:name`,
      `attachment:${ITEM}:description`,
      `packagingUnit:${ITEM}:name`,
    ]) {
      expect(integrationWritableField(field), field).toBe(true);
    }
  });

  it('refuses audience, product.*, seo:*, galleryRole:*, hidden flags, MOQ and returnable', () => {
    for (const field of [
      'audience',
      'product.sku',
      'seo:title',
      'galleryRole:base_image',
      `gallery:${ITEM}:hidden`,
      `attachment:${ITEM}:hidden`,
      'minOrderQuantity',
      'returnable',
    ]) {
      expect(integrationWritableField(field), field).toBe(false);
    }
  });
});

describe('assertIntegrationCells (R13a)', () => {
  const cell = (field: string, scope: ProductScopedWriteCell['scope'] = { level: 'global' }): ProductScopedWriteCell =>
    ({ scope, field, op: { op: 'set', value: 'x' } }) as ProductScopedWriteCell;

  it('passes distinct cells', () => {
    expect(() => assertIntegrationCells([cell('name'), cell('name', { level: 'channel', channelId: C1 })])).not.toThrow();
  });

  it('refuses more than 2 000 cells and a (field, scope) twice; languages compare case-insensitively', () => {
    const many = Array.from({ length: 2001 }, (_, i) => cell(`attribute:k${i}`));
    expect(() => assertIntegrationCells(many)).toThrow(
      expect.objectContaining({ statusCode: 422, details: { field: 'cells' } }),
    );
    const pl = (languageCode: string) => cell('name', { level: 'channel_language', channelId: C1, languageCode });
    expect(firstDuplicateCell([pl('pl-PL'), pl('en-US'), pl('PL-pl')])).toBe(2);
    expect(() => assertIntegrationCells([pl('pl-PL'), pl('pl-pl')])).toThrow(
      expect.objectContaining({ statusCode: 422, details: { field: 'cells', index: 1 } }),
    );
  });
});

/**
 * Feature 172 (`specs/172-product-content-attributes/`, FR-014, FR-042 inbound,
 * research R-7) — a Page Builder content attribute's value is authored on the
 * product content screen only. The write port a connector uses
 * (`catalogProductCommandPort`) refuses a content key in `attributeValues`
 * before anything is written: no transaction is opened and no row is read.
 */
describe('catalogProductCommandPort — content attribute keys (feature 172)', () => {
  const view = (key: string, valueType: string): CatalogAttributeView =>
    ({ id: `ext-${key}`, customFieldDefinitionId: `def-${key}`, key, valueType }) as unknown as CatalogAttributeView;

  function port() {
    const untouched = (): never => {
      throw new Error('the refusal must come before any read or write');
    };
    const service = new CatalogAdminService(
      untouched as unknown as () => EntityManager,
      { emit: untouched } as unknown as CatalogEventBus,
      undefined,
      undefined,
      { run: untouched } as never,
      {
        listAll: async () => [view('buying_guide', 'page_builder'), view('color', 'enum')],
      } as unknown as CatalogAttributeReadService,
    );
    return createCatalogProductCommandPort({
      admin: () => service,
      commandBus: () => ({ run: untouched }) as never,
      importDeps: () => ({}) as never,
    });
  }

  async function refusal(promise: Promise<unknown>): Promise<HttpError> {
    const error = await promise.then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HttpError);
    return error as HttpError;
  }

  it('refuses a content key on create, naming it', async () => {
    const error = await refusal(
      port().create({
        sku: 'PIM-1',
        type: 'simple',
        name: 'Drill',
        description: '',
        categoryIds: [],
        attributeValues: { color: 'red', buying_guide: '<p>Guide</p>' },
        visibility: 'public',
      } as unknown as CreateProductRequest),
    );
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe('ATTRIBUTE_VALUE_REJECTED');
    expect(error.details).toEqual({ code: 'page_builder_content', attributeKeys: 'buying_guide' });
  });

  it('refuses a content key on update, naming it', async () => {
    const error = await refusal(
      port().update('00000000-0000-4000-8000-0000000000p1', {
        attributeValues: { buying_guide: { languages: {} } },
      }),
    );
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe('ATTRIBUTE_VALUE_REJECTED');
    expect(error.details).toEqual({ code: 'page_builder_content', attributeKeys: 'buying_guide' });
  });
});
