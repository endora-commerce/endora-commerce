import { useId, useState, type ChangeEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FileSearch } from 'lucide-react';
import { apiClient, cn } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  EditorSection,
  InlineStatus,
  Label,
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
 * The URL redirects import (`specs/213-url-redirects/contracts/csv-format.md`, T081): the file is
 * checked first — a dry run whose counts and listed rows the operator reads — and "Apply" posts the
 * same file for real. Unlike the catalogue files, a refused row does not stop the run: the owner
 * applies the rows it accepts, so the report says what happened to each row rather than "rolled
 * back". Flattening chains is the operator's choice and is sent with both requests.
 *
 * The codes are `url_redirects`' and are labelled in its words, from its bundle; this module only
 * adds the outcome names and the column refusal, which are the file's. An applied import is undone
 * on `url_redirects`' Imports screen, which the result links to.
 */

type Outcome = 'created' | 'updated' | 'unchanged' | 'deleted' | 'refused' | 'skipped_read_only';

interface ReportRow {
  rowNumber: number;
  outcome: Outcome;
  code?: string;
  details?: Record<string, unknown>;
  message?: string;
  warnings?: string[];
}

interface UrlRedirectsReport {
  imported: number;
  dryRun?: boolean;
  summary?: { created: number; updated: number; unchanged: number; deleted: number; skipped: number; refused: number };
  rows?: ReportRow[];
  rowsTruncated?: number;
  importId?: string;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The counts, in the order the report lists them. */
const COUNTS = ['created', 'updated', 'unchanged', 'deleted', 'skipped', 'refused'] as const;

/** Where an applied import is undone. */
const IMPORTS_SCREEN = '/url-redirects/imports';

/** The refusals the file itself has, beside `url_redirects`' own codes. */
const FILE_REFUSALS: ReadonlySet<string> = new Set(['DUPLICATE_IN_FILE', 'UNKNOWN_SALES_CHANNEL']);

/**
 * A refusal in `url_redirects`' words: `errors.<CODE>`, or `errors.<CODE>.<token>` when the details
 * name one (the module's own rule, `IssueList.refusalMessage`); a refusal of the file's own
 * (`import.refusal.<CODE>`), or the column the grammar refused here.
 */
function refusalLabel(row: ReportRow, t: Translate, tRedirects: Translate): string {
  const code = row.code ?? '';
  if (code === 'VALIDATION_FAILED') {
    const column = row.details?.['column'];
    return t('urlRedirects.columnRefused', { column: typeof column === 'string' ? column : '' });
  }
  if (FILE_REFUSALS.has(code)) return tRedirects(`import.refusal.${code}`);
  if (code.startsWith('URL_REDIRECT_')) {
    const token = row.details?.['code'];
    const sourceList = row.details?.['sourceList'];
    const key = typeof token === 'string' && /^[a-z_]+$/.test(token) ? `errors.${code}.${token}` : `errors.${code}`;
    return tRedirects(key, { sourceList: typeof sourceList === 'string' ? sourceList : '' });
  }
  // A code this screen does not know: the owner's sentence, as it came.
  return row.message ?? code;
}

export function UrlRedirectsImport(): ReactNode {
  const t = useTranslation('import_export');
  const flattenId = useId();
  const [flattenChains, setFlattenChains] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ csv: string; fileName: string; report: UrlRedirectsReport } | null>(null);
  const [applied, setApplied] = useState<UrlRedirectsReport | null>(null);
  const [requestError, setRequestError] = useState<{ step: 'check' | 'apply'; message: string } | null>(null);
  const status = useInlineStatus();

  const post = (csv: string, fileName: string, dryRun: boolean): Promise<{ data: UrlRedirectsReport }> => {
    const qs = new URLSearchParams();
    if (dryRun) qs.set('dryRun', 'true');
    if (flattenChains) qs.set('flattenChains', 'true');
    qs.set('fileName', fileName);
    return apiClient.post<{ data: UrlRedirectsReport }>(`/api/v1/admin/import/url-redirects?${qs.toString()}`, csv, {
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
      const csv = await file.text();
      const res = await post(csv, file.name, true);
      setPending({ csv, fileName: file.name, report: res.data });
      const refused = res.data.summary?.refused ?? 0;
      status.show(t('urlRedirects.checked', { count: res.data.imported, refused }), refused > 0 ? 'warning' : 'info');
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
      const res = await post(pending.csv, pending.fileName, false);
      setPending(null);
      setApplied(res.data);
      const refused = res.data.summary?.refused ?? 0;
      status.show(t('urlRedirects.applied', { count: res.data.imported, refused }), refused > 0 ? 'warning' : 'success');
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
        <div className="flex items-center gap-2">
          <Checkbox
            id={flattenId}
            checked={flattenChains}
            disabled={busy}
            onChange={(event): void => {
              setFlattenChains(event.target.checked);
              // A check belongs to the choice it was made with.
              setPending(null);
              status.clear();
            }}
          />
          <Label htmlFor={flattenId}>{t('urlRedirects.flattenChains')}</Label>
        </div>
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
      <p className="text-xs text-muted-foreground">{t('urlRedirects.flattenChainsHint')}</p>

      {requestError?.step === 'check' ? (
        <Alert variant="destructive">
          <AlertDescription>{requestError.message}</AlertDescription>
        </Alert>
      ) : null}

      {/* Mounted before it has text, so the check's and the apply's results are announced. */}
      <InlineStatus {...status.props} data-testid="url-redirects-import-status" />

      {pending !== null ? (
        <EditorSection as="h3" title={t('urlRedirects.review.title')} className="border-t pt-3">
          <p className="text-sm text-muted-foreground">{t('urlRedirects.review.scope')}</p>
          <Report report={pending.report} />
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
              disabled={busy}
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
          <Report report={applied} />
          {applied.importId !== undefined ? (
            <p className="text-sm">
              <Link to={IMPORTS_SCREEN} className="text-primary hover:underline">
                {t('urlRedirects.openImports')}
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Report({ report }: { readonly report: UrlRedirectsReport }): ReactNode {
  const t = useTranslation('import_export');
  const tRedirects = useTranslation('url_redirects');
  const summary = report.summary;
  const rows = report.rows ?? [];
  return (
    <div className="space-y-3">
      {summary !== undefined ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3 lg:grid-cols-6">
          {COUNTS.map((count) => (
            <div key={count}>
              <dt className="text-muted-foreground">{t(`urlRedirects.count.${count}`)}</dt>
              <dd className="tabular-nums" data-testid={`url-redirects-count-${count}`}>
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
                  {row.outcome === 'refused' ? refusalLabel(row, t, tRedirects) : null}
                  {row.warnings !== undefined && row.warnings.length > 0 ? (
                    <ul className="list-disc space-y-0.5 pl-4">
                      {row.warnings.map((warning) => (
                        <li key={warning}>{tRedirects(`warnings.${warning}`)}</li>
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
