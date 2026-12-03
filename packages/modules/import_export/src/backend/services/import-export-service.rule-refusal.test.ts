import { describe, expect, it, vi } from 'vitest';
import type { BulkImportReport, ImportProfile } from '@endora-commerce/contracts';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: () => true } };
});

const { ImportExportService } = await import('./import-export-service.js');
type Ports = ConstructorParameters<typeof ImportExportService>[0];

/**
 * `specs/193-admin-form-extensions/` D-300.93, D-300.95 (issue #2156) — a products row a field rule
 * refused reaches the report with the owner's `code` and `details[]`, each with its file column,
 * on the *Check file* dry run as on the import: the row number is the file's, everything else the
 * owner's.
 */

const PROFILE: ImportProfile = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Default',
  entity: 'products',
  sourceLanguageForGlobal: null,
  localeMapping: [],
} as unknown as ImportProfile;

const refused: BulkImportReport = {
  imported: 0,
  errors: [
    {
      index: 0,
      reason: 'FIELD_RULE_VIOLATION: Some values break the rules of this form.',
      code: 'FIELD_RULE_VIOLATION',
      details: [{ path: 'name', code: 'too_long', params: { limit: 120 }, column: 'name' }],
    },
  ],
};

function serviceReporting(report: BulkImportReport) {
  const importProducts = vi.fn(async () => report);
  const ports = {
    salesChannels: { listAll: async () => [] },
    catalogAttributes: { listAll: async () => [] },
    catalogProducts: { findBySkus: async () => [] },
    catalogBulkImport: { importProducts },
  } as unknown as Ports;
  return { service: new ImportExportService(ports), importProducts };
}

describe('ImportExportService — a field-rule refusal of a products row (D-300.93, D-300.95)', () => {
  it.each([true, false])('carries the owner’s code and details on the row error (dryRun %s)', async (dryRun) => {
    const { service, importProducts } = serviceReporting(refused);
    const report = await service.importFromCsv('products', `sku,name\nSKU-1,${'x'.repeat(130)}\n`, {
      profileId: PROFILE.id,
      dryRun,
      loadProfile: async () => PROFILE,
    });

    expect(importProducts).toHaveBeenCalledWith(expect.any(Array), dryRun ? { dryRun: true } : undefined);
    expect(report.errors).toEqual([
      {
        rowNumber: 2,
        reason: 'FIELD_RULE_VIOLATION: Some values break the rules of this form.',
        code: 'FIELD_RULE_VIOLATION',
        details: [{ path: 'name', code: 'too_long', params: { limit: 120 }, column: 'name' }],
      },
    ]);
    // A row error, never a field error: nothing of the row applied.
    expect(report.fieldErrors ?? []).toEqual([]);
  });

  it('adds neither key to a row error the owner gave none', async () => {
    const { service } = serviceReporting({ imported: 0, errors: [{ index: 0, reason: 'unknown sku: SKU-1' }] });
    const report = await service.importFromCsv('products', 'sku,name\nSKU-1,Drill\n', {
      profileId: PROFILE.id,
      dryRun: true,
      loadProfile: async () => PROFILE,
    });
    expect(report.errors).toEqual([{ rowNumber: 2, reason: 'unknown sku: SKU-1' }]);
  });
});
