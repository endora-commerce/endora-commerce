import { useId, type ReactNode } from 'react';
import type { BulkImportWarning } from '@endora-commerce/contracts';
import {
  Alert,
  AlertDescription,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { fieldErrorLabels, warningLabel } from '../lib/import-report.js';

/**
 * The two lists every import report can carry besides its count (`specs/214-category-url-keys/`):
 * the cells refused while the rest of their row applied, and the run's warnings. Shared by the
 * one-step import and the products import, so a report reads the same whichever entity it is.
 *
 * Each list is named by its heading, so a screen reader lands on "Refused cells" or "Warnings"
 * rather than on an unnamed table. `as` is the heading's level under the caller's own outline.
 */

type HeadingLevel = 'h3' | 'h4';

export interface RefusedCell {
  /** The spreadsheet row, 1-based, the header being row 1 — as the server counts it. */
  rowNumber: number;
  column: string;
  code: string;
}

export function RefusedCellsTable({ fieldErrors, as = 'h3' }: { fieldErrors: readonly RefusedCell[]; as?: HeadingLevel }): ReactNode {
  const Heading = as;
  const t = useTranslation('import_export');
  const headingId = useId();
  if (fieldErrors.length === 0) return null;
  return (
    <div className="space-y-1">
      <Heading id={headingId} className="text-sm font-semibold">
        {t('report.fieldErrors.title')}
      </Heading>
      <Table aria-labelledby={headingId}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('column.rowNumber')}</TableHead>
            <TableHead>{t('report.fieldErrors.column')}</TableHead>
            <TableHead>{t('column.reason')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {fieldErrors.map((err, position) => (
            // A row can repeat a column and a code; the list is never reordered, so its position is a stable key.
            <TableRow key={position}>
              <TableCell className="tabular-nums">{err.rowNumber}</TableCell>
              <TableCell className="font-mono text-xs">{err.column}</TableCell>
              <TableCell>{fieldErrorLabels.label(t, err.code)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** A warning refuses nothing: the list says what to check, in a warning banner, by row where it names one. */
export function ImportWarningsList({ warnings, as = 'h3' }: { warnings: readonly BulkImportWarning[]; as?: HeadingLevel }): ReactNode {
  const Heading = as;
  const t = useTranslation('import_export');
  const headingId = useId();
  if (warnings.length === 0) return null;
  return (
    <Alert variant="warning" live="polite">
      <AlertDescription>
        <Heading id={headingId} className="mb-1 text-sm font-semibold">
          {t('report.warnings.title')}
        </Heading>
        <ul aria-labelledby={headingId} className="list-disc space-y-1 pl-4">
          {warnings.map((warning, position) => (
            <li key={position}>{warningLabel(warning, t)}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}
