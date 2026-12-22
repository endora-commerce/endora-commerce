import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { CatalogAdminService, type CatalogEventBus } from './catalog-admin.service.js';
import type { CatalogAttributeReadService } from './catalog-attribute-read.service.js';
import { SYSTEM_PRODUCT_SCOPE } from './admin-product-visibility.js';

/**
 * `specs/208-quote-line-editing/` (review, fix round 1, finding 1) — an attribute-filtered list, total or
 * id resolution that reaches its 5 s statement timeout raises PostgreSQL `57014`. That is an answer about
 * the filter, not a server fault: `400 VALIDATION_FAILED` asking to narrow it, with the original error
 * logged in full. Any other database error, and a `57014` outside the attribute-filtered path, is unchanged.
 */

/** What MikroORM's `DriverException` carries: the driver error's own properties, `code` among them. */
function driverError(code: string): Error {
  return Object.assign(new Error('canceling statement due to statement timeout'), { code, severity: 'ERROR' });
}

function rig(failWith: (sql: string) => Error | null) {
  const em = {
    execute: async (sql: string) => {
      if (sql.includes('current_setting')) return [{ previous: '0' }];
      if (sql.includes('set_config')) return [];
      const error = failWith(sql);
      if (error) throw error;
      return [];
    },
    transactional: async <T>(fn: (tx: EntityManager) => Promise<T>) => fn(em as unknown as EntityManager),
  };
  const attributeRead = {
    listAll: async () => [{ key: 'brand', valueType: 'string', isFilterable: true, isVariantAxis: false, options: [] }],
  } as unknown as CatalogAttributeReadService;
  const warnings: Array<{ obj: object; msg: string }> = [];
  const log = { warn: (obj: object, msg: string) => void warnings.push({ obj, msg }) };
  const service = new CatalogAdminService(
    () => em as unknown as EntityManager,
    {} as CatalogEventBus,
    undefined,
    undefined,
    undefined,
    attributeRead,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    log,
  );
  return { service, warnings };
}

const filtered = { attributeFilters: [{ key: 'brand', values: ['acme'] }] };

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

describe('admin product list — an attribute filter past its statement timeout (spec 208)', () => {
  it.each([
    ['the list page', 'order by'],
    ['the total', 'count(*)'],
  ])('%s timing out → 400 VALIDATION_FAILED asking to narrow the filter, logged in full', async (_label, marker) => {
    const original = driverError('57014');
    const { service, warnings } = rig((sql) => (sql.includes(marker) ? original : null));
    const error = await refusal(service.listProducts(SYSTEM_PRODUCT_SCOPE, filtered));
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(error.message).toMatch(/narrow/i);
    expect(error.details).toEqual([{ path: 'filter', issue: 'attribute_filter_too_broad' }]);
    expect(warnings).toHaveLength(1);
    expect((warnings[0]!.obj as { err: unknown }).err).toBe(original);
  });

  it('resolve-ids timing out answers the same 400', async () => {
    const { service, warnings } = rig((sql) => (sql.includes('count(*)') ? driverError('57014') : null));
    const error = await refusal(service.resolveProductIds(SYSTEM_PRODUCT_SCOPE, filtered));
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(warnings).toHaveLength(1);
  });

  it('another database error is rethrown unchanged and not logged here', async () => {
    const other = driverError('40001');
    const { service, warnings } = rig((sql) => (sql.includes('count(*)') ? other : null));
    await expect(service.listProducts(SYSTEM_PRODUCT_SCOPE, filtered)).rejects.toBe(other);
    expect(warnings).toHaveLength(0);
  });

  it('a 57014 without an attribute filter is not turned into a 400', async () => {
    const original = driverError('57014');
    const { service } = rig((sql) => (sql.includes('count(*)') ? original : null));
    await expect(service.resolveProductIds(SYSTEM_PRODUCT_SCOPE, { q: 'x' })).rejects.toBe(original);
  });
});
