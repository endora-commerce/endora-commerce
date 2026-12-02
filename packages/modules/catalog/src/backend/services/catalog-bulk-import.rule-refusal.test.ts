import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ProductImportCell } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';

import { CatalogBulkImportService } from './catalog-bulk-import.service.js';
import type { ScopedImportDeps } from './scoped-values-import.js';

/**
 * `specs/193-admin-form-extensions/` D-300.93 (SC-002, US scenario 4) — a
 * products-import row a field rule refuses carries the rule's `details[]` on its
 * row error, with `code: 'FIELD_RULE_VIOLATION'` and the CSV `column` where a
 * cell maps to the path. It is not a field error: the rule discarded the row's
 * whole Command, so nothing of the row applied.
 */

const SKU = 'SKU-1';
const PRODUCT_ID = '00000000-0000-4000-8000-000000000001';

function serviceRefusing(error: Error): CatalogBulkImportService {
  const em = { find: async () => [{ id: PRODUCT_ID, sku: SKU }] } as unknown as EntityManager;
  const bus = {
    run: async () => {
      throw error;
    },
  } as unknown as CommandBus;
  return new CatalogBulkImportService(bus, undefined, { emFactory: () => em, importDeps: {} as ScopedImportDeps });
}

const ruleViolation = (details: unknown[]) =>
  new HttpError(422, 'FIELD_RULE_VIOLATION', 'Some values break the rules of this form.', details as unknown as Record<string, unknown>);

const nameAt = (column: string, scope: ProductImportCell['scope'] = { level: 'global' }): ProductImportCell => ({
  scope,
  field: 'name',
  op: { op: 'set', value: 'x'.repeat(200) },
  column,
});

describe('CatalogBulkImportService.importProducts — a field-rule refusal of a row (D-300.93)', () => {
  it('reports the row with the code and the rule’s details, naming the cell’s column', async () => {
    const service = serviceRefusing(
      ruleViolation([{ path: 'name', code: 'too_long', params: { limit: 120 }, message: 'Too long.' }]),
    );
    const report = await service.importProducts([{ sku: SKU, cells: [nameAt('name')] }]);
    expect(report.imported).toBe(0);
    expect(report.errors).toEqual([
      {
        index: 0,
        reason: 'FIELD_RULE_VIOLATION: Some values break the rules of this form.',
        code: 'FIELD_RULE_VIOLATION',
        details: [{ path: 'name', code: 'too_long', params: { limit: 120 }, column: 'name' }],
      },
    ]);
    // Not a field error: the row's other cells did not apply.
    expect(report.fieldErrors).toBeUndefined();
  });

  it('names the column of the cell a slot path was projected onto', async () => {
    const service = serviceRefusing(
      ruleViolation([{ path: 'extensions.erp.label', code: 'too_long', message: 'Too long.', projectedOnto: 'name' }]),
    );
    const report = await service.importProducts([{ sku: SKU, cells: [nameAt('Name (PL)')] }]);
    expect(report.errors[0]!.details).toEqual([{ path: 'extensions.erp.label', code: 'too_long', column: 'Name (PL)' }]);
  });

  it('leaves the column out where no cell of the row maps to the path, or more than one does', async () => {
    const service = serviceRefusing(
      ruleViolation([
        { path: 'description', code: 'required', message: 'Required.' },
        { path: 'name', code: 'too_long', params: { limit: 120 }, message: 'Too long.' },
      ]),
    );
    const cells = [nameAt('name'), nameAt('name@web/pl-PL', { level: 'channel_language', channelId: 'web', languageCode: 'pl-PL' })];
    const report = await service.importProducts([{ sku: SKU, cells }]);
    expect(report.errors[0]!.details).toEqual([
      { path: 'description', code: 'required' },
      { path: 'name', code: 'too_long', params: { limit: 120 } },
    ]);
  });

  it('keeps any other refusal of the whole product as it was, without details', async () => {
    const service = serviceRefusing(new HttpError(404, 'NOT_FOUND', 'Product not found.'));
    const report = await service.importProducts([{ sku: SKU, cells: [nameAt('name')] }]);
    expect(report.errors).toEqual([{ index: 0, reason: 'NOT_FOUND: Product not found.' }]);
  });
});
