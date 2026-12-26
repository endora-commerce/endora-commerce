import { useState, type ChangeEvent, type ReactNode } from 'react';
import { FileSearch } from 'lucide-react';
import { apiClient, cn } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  EditorSection,
  InlineStatus,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { errorMessage } from './import-profiles-api.js';

/**
 * The import of an entity whose refused rows do not stop the run — URL redirects (spec 213) and
 * filter landing pages (spec 218). The file is checked first — a dry run whose counts and listed
 * rows the operator reads — and "Apply" posts the same file for real. Both requests send the `File`
 * itself, as its bytes under `Content-Type: text/csv` (spec 216, FR-027): the server's strict UTF-8
 * decode then sees what the file holds, and a file that is not UTF-8 is refused `not_utf8` with its
 * row, worded by {@link errorMessage} as every import screen words it.
 *
 * Each refused row and each warning comes with the sentence its owner wrote in the request's
 * language (`specs/conventions/module-i18n.md`, case 1), shown with its code beside it. This module
 * labels only the outcomes, the counts and the column refusal — the file's own. The sentences that
 * name what is imported come from the entity's own keys, `<messages>.checked` and the like.
 */

type Outcome = 'created' | 'updated' | 'unchanged' | 'deleted' | 'refused' | 'skipped_read_only';

interface ReportRow {
  rowNumber: number;
  outcome: Outcome;
  code?: string;
  details?: Record<string, unknown>;
  message?: string;
  warnings?: string[];
  warningMessages?: Array<{ code: string; message: string }>;
}

export interface RowReport {
  imported: number;
  dryRun?: boolean;
  summary?: { created: number; updated: number; unchanged: number; deleted: number; skipped: number; refused: number };
  rows?: ReportRow[];
  rowsTruncated?: number;
  importId?: string;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

export type RowReportCount = 'created' | 'updated' | 'unchanged' | 'deleted' | 'skipped' | 'refused';

export interface RowReportImportProps {
  /** The entity's slug. */
  readonly entity: string;
  /** The prefix of the keys whose sentences name the entity: `checked`, `applied` and `review.scope`. */
  readonly messages: string;
  /** The counts this entity's report can hold, in the order they are listed. */
  readonly counts: readonly RowReportCount[];
  /** Query parameters both requests send besides `dryRun` and `fileName`. */
  readonly params?: Readonly<Record<string, string>>;
  /** Controls shown before the file button; changing one calls `reset`. */
  readonly options?: (state: { readonly busy: boolean; readonly reset: () => void }) => ReactNode;
  readonly hint?: string;
  /** Shown under an applied import's report. */
  readonly appliedNote?: (report: RowReport) => ReactNode;
}

/** A refusal's sentence: the column the grammar refused here, in this module's words, or the owner's sentence as it came. */
function refusalLabel(row: ReportRow, t: Translate): string {
  if (row.code === 'VALIDATION_FAILED') {
    const column = row.details?.['column'];
    if (typeof column === 'string') return t('urlRedirects.columnRefused', { column });
  }
  return row.message ?? row.code ?? '';
}

/** Whether applying the checked file would create, change or delete a row. A report without counts is taken to. */
function changesAnything({ summary }: RowReport): boolean {
  return summary === undefined || summary.created + summary.updated + summary.deleted > 0;
}

/** A code, as secondary text beside the sentence it stands for. */
function Code({ code }: { readonly code: string }): ReactNode {
  return <code className="ml-2 font-mono text-xs text-muted-foreground">{code}</code>;
}

export function RowReportImport({ entity, messages, counts, params = {}, options, hint, appliedNote }: RowReportImportProps): ReactNode {
  const t = useTranslation('import_export');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ file: File; fileName: string; report: RowReport } | null>(null);
  const [applied, setApplied] = useState<RowReport | null>(null);
  const [requestError, setRequestError] = useState<{ step: 'check' | 'apply'; message: string } | null>(null);
  const status = useInlineStatus();

  const post = (file: File, fileName: string, dryRun: boolean): Promise<{ data: RowReport }> => {
    const qs = new URLSearchParams();
    if (dryRun) qs.set('dryRun', 'true');
    for (const [name, value] of Object.entries(params)) qs.set(name, value);
    qs.set('fileName', fileName);
    // `apiClient` sends a Blob as it is, under the content type given here.
    return apiClient.post<{ data: RowReport }>(`/api/v1/admin/import/${entity}?${qs.toString()}`, file, {
      headers: { 'Content-Type': 'text/csv' },
    });
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setPending(null);
    setApplied(null);
    setRequestError(null);
    status.clear();
    try {
      const res = await post(file, file.name, true);
      setPending({ file, fileName: file.name, report: res.data });
      const refused = res.data.summary?.refused ?? 0;
      status.show(t(`${messages}.checked`, { count: res.data.imported, refused }), refused > 0 ? 'warning' : 'info');
    } catch (err) {
      setRequestError({ step: 'check', message: errorMessage(err, t, 'error.import') });
    } finally {
      setBusy(false);
    }
  };

  const apply = async (): Promise<void> => {
    if (pending === null) return;
    setBusy(true);
    setRequestError(null);
    try {
      const res = await post(pending.file, pending.fileName, false);
      setPending(null);
      setApplied(res.data);
      const refused = res.data.summary?.refused ?? 0;
      status.show(t(`${messages}.applied`, { count: res.data.imported, refused }), refused > 0 ? 'warning' : 'success');
    } catch (err) {
      setRequestError({ step: 'apply', message: errorMessage(err, t, 'error.import') });
    } finally {
      setBusy(false);
    }
  };

  const discard = (): void => {
    setPending(null);
    setRequestError(null);
    status.clear();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {options?.({
          busy,
          // A check belongs to the choices it was made with.
          reset: () => {
            setPending(null);
            status.clear();
          },
        })}
        <Button
          asChild
          size="sm"
          variant={pending === null ? 'default' : 'outline'}
          disabled={busy}
          className={cn(
            'max-lg:min-h-11 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2',
            busy ? 'cursor-wait opacity-70' : 'cursor-pointer',
          )}
        >
          <label className="relative" aria-busy={busy && pending === null ? true : undefined}>
            <FileSearch />
            {busy && pending === null ? t('urlRedirects.checking') : t('urlRedirects.checkFile')}
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={busy}
              onChange={(event): void => {
                void onFile(event);
              }}
              className="absolute inset-0 cursor-[inherit] opacity-0"
            />
          </label>
        </Button>
      </div>
      {hint !== undefined ? <p className="text-xs text-muted-foreground">{hint}</p> : null}

      {requestError?.step === 'check' ? (
        <Alert variant="destructive">
          <AlertDescription>{requestError.message}</AlertDescription>
        </Alert>
      ) : null}

      {/* Mounted before it has text, so the check's and the apply's results are announced. */}
      <InlineStatus {...status.props} data-testid={`${entity}-import-status`} />

      {pending !== null ? (
        <EditorSection as="h3" title={t('urlRedirects.review.title')} className="border-t pt-3">
          <p className="text-sm text-muted-foreground">
            {changesAnything(pending.report) ? t(`${messages}.review.scope`) : t('urlRedirects.review.nothing')}
          </p>
          <Report report={pending.report} entity={entity} counts={counts} />
          {requestError?.step === 'apply' ? (
            <Alert variant="destructive">
              <AlertDescription>{requestError.message}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={discard}>
              {t('urlRedirects.cancel')}
            </Button>
            <Button
              type="button"
              disabled={busy || !changesAnything(pending.report)}
              aria-busy={busy ? true : undefined}
              onClick={(): void => {
                void apply();
              }}
            >
              {busy ? t('urlRedirects.applying') : t('urlRedirects.apply')}
            </Button>
          </div>
        </EditorSection>
      ) : null}

      {applied !== null ? (
        <div className="space-y-3">
          <Report report={applied} entity={entity} counts={counts} applied />
          {appliedNote?.(applied)}
        </div>
      ) : null}
    </div>
  );
}

function Report({
  report,
  entity,
  counts,
  applied = false,
}: { readonly report: RowReport; readonly applied?: boolean } & Pick<RowReportImportProps, 'entity' | 'counts'>): ReactNode {
  const t = useTranslation('import_export');
  const summary = report.summary;
  const rows = report.rows ?? [];
  return (
    <div className="space-y-3">
      {summary !== undefined ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3 lg:grid-cols-6">
          {counts.map((count) => (
            <div key={count}>
              <dt className="text-muted-foreground">{applied ? t(`urlRedirects.countApplied.${count}`) : t(`urlRedirects.count.${count}`)}</dt>
              <dd className="tabular-nums" data-testid={`${entity}-count-${count}`}>
                {summary[count]}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {report.rowsTruncated !== undefined && report.rowsTruncated > 0 ? (
        <Alert variant="warning">
          <AlertDescription>{t('urlRedirects.truncated', { count: report.rowsTruncated, shown: rows.length })}</AlertDescription>
        </Alert>
      ) : null}

      {rows.length > 0 ? (
        <Table aria-label={t('urlRedirects.rows')}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('column.rowNumber')}</TableHead>
              <TableHead>{t('urlRedirects.column.outcome')}</TableHead>
              <TableHead>{t('column.reason')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, position) => (
              // The list is never reordered, so its position is a stable key.
              <TableRow key={position}>
                <TableCell className="tabular-nums">{row.rowNumber}</TableCell>
                <TableCell>{t(`urlRedirects.outcome.${row.outcome}`)}</TableCell>
                <TableCell>
                  {row.outcome === 'refused' ? (
                    <p>
                      {refusalLabel(row, t)}
                      {row.code !== undefined ? <Code code={row.code} /> : null}
                    </p>
                  ) : null}
                  {row.warnings !== undefined && row.warnings.length > 0 ? (
                    <ul className="list-disc space-y-0.5 pl-4">
                      {(row.warningMessages ?? row.warnings.map((code) => ({ code, message: code }))).map((warning) => (
                        <li key={warning.code}>
                          {warning.message}
                          {warning.message !== warning.code ? <Code code={warning.code} /> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </div>
  );
}
