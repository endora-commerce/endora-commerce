import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: () => true } };
});

const { ImportExportService } = await import('./import-export-service.js');
type Ports = ConstructorParameters<typeof ImportExportService>[0];

/**
 * Feature 214 (coordinator ruling on PR-6) — a categories file past catalog's lock bound that waits
 * out the category key namespace is refused as a whole: catalog throws
 * `409 CATEGORIES_IMPORT_IN_PROGRESS` and the import answers that refusal, as it answers every other
 * whole-file refusal, rather than a report with a row error.
 */
describe('categories import — a file refused as a whole by catalog', () => {
  it('answers catalog’s 409 CATEGORIES_IMPORT_IN_PROGRESS unchanged, with no report', async () => {
    const refusal = new HttpError(409, ERROR_CODES.CATEGORIES_IMPORT_IN_PROGRESS, 'Another categories file is being imported.');
    const ports = {
      catalogCategories: { listAll: async () => [] },
      salesChannels: { listAll: async () => [] },
      catalogBulkImport: {
        exportCategoryUrlKeys: async () => [],
        importCategories: async () => {
          throw refusal;
        },
      },
    } as unknown as Ports;
    const csv = 'id,slug,parent_slug,sort_order,name_en,is_active\n,tools,,0,Tools,true\n';
    await expect(new ImportExportService(ports).importFromCsv('categories', csv)).rejects.toBe(refusal);
  });
});
