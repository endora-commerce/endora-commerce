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
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { useModulePresence } from '@endora-commerce/admin-kit/lib';
import { fieldErrorLabels, rowErrorReason, warningLabel } from '../lib/import-report.js';

/**
 * The lists every import report can carry besides its count (`specs/214-category-url-keys/`): the
 * rows that rolled a file back, the cells refused while the rest of their row applied, and the
 * run's warnings. Shared by the one-step import and the products import, so a report reads the
 * same whichever entity it is.
 *
 * Each list is named by its heading, so a screen reader lands on "Refused cells" or "Warnings"
 * rather than on an unnamed table. `as` is the heading's level under the caller's own outline.
 *
 * None of them is a live region: the caller announces the outcome once, in its status sentence,
 * and the lists are read when the operator goes to them. A list longer than
 * {@link REPORT_LIST_LIMIT} shows its first entries and says how many more the whole list holds —
 * a first categories file can refuse thousands of keys (`limit_reached`).
 */

type HeadingLevel = 'h3' | 'h4';

/** How many entries of one list the screen shows. */
export const REPORT_LIST_LIMIT = 100;

/** "…and N more", under a list cut at {@link REPORT_LIST_LIMIT}; nothing for a list that fits. */
function MoreEntries({ total }: { total: number }): ReactNode {
  const t = useTranslation('import_export');
  const more = total - REPORT_LIST_LIMIT;
  if (more <= 0) return null;
  return <p className="text-xs text-muted-foreground">{t('report.more', { count: more })}</p>;
}

export interface RefusedCell {
  /** The spreadsheet row, 1-based, the header being row 1 — as the server counts it. */
  rowNumber: number;
  column: string;
  code: string;
}

/** The rows of a rolled-back file, with the reason each was refused. */
export function RowErrorsTable({
  errors,
  as = 'h3',
  title,
}: {
  /** Spec 216 — the list's heading where the default ("Rows that stopped the import") is untrue. */
  title?: string;
  /** `code` — spec 216: a refused row's code, worded by `rowErrorReason` when it has a sentence. */
  errors: ReadonlyArray<{ rowNumber: number; reason: string; code?: string | undefined }>;
  as?: HeadingLevel;
}): ReactNode {
  const Heading = as;
  const t = useTranslation('import_export');
  const headingId = useId();
  if (errors.length === 0) return null;
  return (
    <div className="space-y-1">
      <Heading id={headingId} className="text-sm font-semibold">
        {title ?? t('report.rowErrors.title')}
      </Heading>
      <Table aria-labelledby={headingId}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('column.rowNumber')}</TableHead>
            <TableHead>{t('column.reason')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {errors.slice(0, REPORT_LIST_LIMIT).map((err, position) => (
            // A row can repeat a reason; the list is never reordered, so its position is a stable key.
            <TableRow key={position}>
              <TableCell className="tabular-nums">{err.rowNumber}</TableCell>
              <TableCell>{rowErrorReason(err, t)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <MoreEntries total={errors.length} />
    </div>
  );
}

export function RefusedCellsTable({
  fieldErrors,
  as = 'h3',
  title,
}: {
  fieldErrors: readonly RefusedCell[];
  as?: HeadingLevel;
  /** Spec 216 — the list's heading, for a screen whose tense or outcome the default does not fit. */
  title?: string;
}): ReactNode {
  const Heading = as;
  const t = useTranslation('import_export');
  const headingId = useId();
  if (fieldErrors.length === 0) return null;
  return (
    <div className="space-y-1">
      <Heading id={headingId} className="text-sm font-semibold">
        {title ?? t('report.fieldErrors.title')}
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
          {fieldErrors.slice(0, REPORT_LIST_LIMIT).map((err, position) => (
            // A row can repeat a column and a code; the list is never reordered, so its position is a stable key.
            <TableRow key={position}>
              <TableCell className="tabular-nums">{err.rowNumber}</TableCell>
              <TableCell className="font-mono text-xs">{err.column}</TableCell>
              <TableCell>{fieldErrorLabels.label(t, err.code)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <MoreEntries total={fieldErrors.length} />
    </div>
  );
}

/** A warning refuses nothing: the list says what to check, in a warning banner, by row where it names one. */
export function ImportWarningsList({ warnings, as = 'h3' }: { warnings: readonly BulkImportWarning[]; as?: HeadingLevel }): ReactNode {
  const Heading = as;
  const t = useTranslation('import_export');
  const seoPresent = useModulePresence().isPresent('seo');
  const { tPlural } = useTranslationContext();
  const headingId = useId();
  if (warnings.length === 0) return null;
  const plural = (key: string, count: number, params?: Record<string, string | number>): string =>
    tPlural('import_export', key, count, params);
  return (
    <Alert variant="warning" live="off">
      <AlertDescription>
        <Heading id={headingId} className="mb-1 text-sm font-semibold">
          {t('report.warnings.title')}
        </Heading>
        <ul aria-labelledby={headingId} className="list-disc space-y-1 pl-4">
          {warnings.slice(0, REPORT_LIST_LIMIT).map((warning, position) => (
            <li key={position}>{warningLabel(warning, t, { seoPresent, plural })}</li>
          ))}
        </ul>
        <MoreEntries total={warnings.length} />
      </AlertDescription>
    </Alert>
  );
}
