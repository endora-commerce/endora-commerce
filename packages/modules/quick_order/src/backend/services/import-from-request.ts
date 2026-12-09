import type { QuickOrderImportRequest } from '@endora-commerce/contracts';
import { parseCsvRows, type ParseOutcome } from './import-rows.js';
import { parseXlsxRows } from './excel-importer.js';
import { assertImportFileSize } from './import-limits.js';

/**
 * Turn an import request body (pasted CSV or an uploaded CSV / .xlsx file)
 * into normalized rows. Shared by the storefront and admin import routes so
 * both branch on format identically (feature 039). An uploaded file over the
 * byte limit is refused before it is read, whatever its kind.
 */
export async function parseImportRequest(
  body: Pick<QuickOrderImportRequest, 'csv' | 'file'>,
): Promise<ParseOutcome> {
  if (body.file) {
    const buffer = Buffer.from(body.file.contentBase64, 'base64');
    assertImportFileSize(buffer);
    return body.file.filename.toLowerCase().endsWith('.xlsx')
      ? parseXlsxRows(buffer)
      : parseCsvRows(buffer.toString('utf8'));
  }
  return parseCsvRows(body.csv ?? '');
}
