import { apiBaseUrl } from '@endora-commerce/admin-kit/lib';
import { buildExportQuery, type ExportQueryState } from './editor-model.js';

/**
 * The CSV export's URL (spec 206 WP-9, #2425) — a download link rather than a
 * fetch: the browser saves the file under the name the server gives it, and
 * sends the session cookie as it does for every admin request.
 */
export function translationsExportHref(state: ExportQueryState): string {
  return `${apiBaseUrl}/api/v1/admin/i18n/translations/export.csv?${buildExportQuery(state)}`;
}
