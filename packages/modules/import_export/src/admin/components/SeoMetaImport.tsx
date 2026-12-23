import { useState, type ChangeEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FileSearch } from 'lucide-react';
import type { BulkImportWarning } from '@endora-commerce/contracts';
import { apiClient, cn } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  EditorSection,
  InlineStatus,
  useInlineStatus,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { errorMessage } from './import-profiles-api.js';
import {
  ImportWarningsList,
  RefusedCellsTable,
  RowErrorsTable,
  type RefusedCell,
} from './ImportReportLists.js';

/**
 * The SEO metadata sheet's import in the centre (`specs/216-seo-metadata-import-export/` US4, T093;
 * `contracts/seo-meta-sheet.md` §1, §6, §7; `contracts/admin-api.md` §1, §3).
 *
 * The file is checked first — `POST /api/v1/admin/import/seo_meta?dryRun=true` with the file's own
 * bytes as `text/csv`, so the server's strict UTF-8 decode sees what the file holds — and the
 * operator reads the counts by outcome, the refused rows and cells and the warnings before **Apply**
 * posts the same file for real. Refused rows and cells are left out and the rest applies, so
 * re-uploading the corrected refused rows alone is safe. An applied import that changed anything is
 * undone on the SEO screen, under Recent imports, which the result links to.
 *
 * The report is the centre's `ImportReport` (§6): row numbers as a spreadsheet shows them, the
 * whole `outcomes`, and `importId` — `null` on a dry run or when nothing changed.
 */

/** The counts, in the order the report lists them (`seoMetaImportOutcomesSchema`). */
const OUTCOMES = ['created', 'updated', 'removed', 'unchanged', 'refused'] as const;
type Outcome = (typeof OUTCOMES)[number];

interface SeoMetaImportReport {
  imported: number;
  dryRun?: boolean;
  outcomes?: Record<Outcome, number>;
  importId?: string | null;
  errors: Array<{ rowNumber: number; reason: string; code?: string }>;
  fieldErrors?: RefusedCell[];
  warnings?: BulkImportWarning[];
  truncated?: { errors: number; fieldErrors: number };
}

/** Where an applied sheet is undone (`seo`'s screen; the anchor of its Recent imports). */
const RECENT_IMPORTS = '/seo#recent-imports';

export function SeoMetaImport(): ReactNode {
  const t = useTranslation('import_export');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ file: File; report: SeoMetaImportReport } | null>(null);
  const [applied, setApplied] = useState<SeoMetaImportReport | null>(null);
  // An error belongs to the step that produced it: a failed check under the file control, a
  // failed apply beside Apply, where the checked file is still waiting.
  const [requestError, setRequestError] = useState<{
    step: 'check' | 'apply';
    message: string;
  } | null>(null);
  const status = useInlineStatus();

  const post = (file: File, dryRun: boolean): Promise<{ data: SeoMetaImportReport }> => {
    const qs = new URLSearchParams({ dryRun: dryRun ? 'true' : 'false', fileName: file.name });
    return apiClient.post<{ data: SeoMetaImportReport }>(
      `/api/v1/admin/import/seo_meta?${qs.toString()}`,
      file,
      {
        headers: { 'Content-Type': 'text/csv' },
      },
    );
  };

  const refusedOf = (report: SeoMetaImportReport): number =>
    report.outcomes?.refused ?? report.errors.length;
  const anyRefusal = (report: SeoMetaImportReport): boolean =>
    refusedOf(report) > 0 || (report.fieldErrors?.length ?? 0) > 0;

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
      const res = await post(file, true);
      setPending({ file, report: res.data });
      status.show(
        t('seoMeta.checked', { count: res.data.imported, refused: refusedOf(res.data) }),
        anyRefusal(res.data) ? 'warning' : 'info',
      );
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
      const res = await post(pending.file, false);
      setPending(null);
      setApplied(res.data);
      if (res.data.imported === 0 && !anyRefusal(res.data))
        status.show(t('seoMeta.appliedNothing'), 'info');
      else
        status.show(
          t('seoMeta.applied', { count: res.data.imported, refused: refusedOf(res.data) }),
          anyRefusal(res.data) ? 'warning' : 'success',
        );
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
            {busy && pending === null ? t('seoMeta.checking') : t('seoMeta.checkFile')}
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

      {requestError?.step === 'check' ? (
        <Alert variant="destructive">
          <AlertDescription>{requestError.message}</AlertDescription>
        </Alert>
      ) : null}

      {/* Mounted before it has text, so the check's and the apply's results are announced. */}
      <InlineStatus {...status.props} data-testid="seo-meta-import-status" />

      {pending !== null ? (
        <EditorSection as="h3" title={t('seoMeta.review.title')} className="border-t pt-3">
          <p className="text-sm text-muted-foreground">{t('seoMeta.review.scope')}</p>
          <Report report={pending.report} />
          {requestError?.step === 'apply' ? (
            <Alert variant="destructive">
              <AlertDescription>{requestError.message}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={discard}>
              {t('seoMeta.cancel')}
            </Button>
            <Button
              type="button"
              disabled={busy}
              aria-busy={busy ? true : undefined}
              onClick={(): void => {
                void apply();
              }}
            >
              {busy ? t('seoMeta.applying') : t('seoMeta.apply')}
            </Button>
          </div>
        </EditorSection>
      ) : null}

      {applied !== null ? (
        <div className="space-y-3">
          <Report report={applied} />
          {/* `importId` is the applied import's id; `null` when nothing changed, which leaves nothing to undo. */}
          {typeof applied.importId === 'string' ? (
            <p className="text-sm">
              <Link to={RECENT_IMPORTS} className="text-primary underline underline-offset-2">
                {t('seoMeta.undoLink')}
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Report({ report }: { readonly report: SeoMetaImportReport }): ReactNode {
  const t = useTranslation('import_export');
  const outcomes = report.outcomes;
  return (
    <div className="space-y-3">
      {outcomes !== undefined ? (
        // The group names the counts; the list itself keeps its own semantics (`dt` / `dd`).
        <div role="group" aria-label={t('seoMeta.counts')}>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3 lg:grid-cols-5">
            {OUTCOMES.map((outcome) => (
              <div key={outcome}>
                <dt className="text-muted-foreground">{t(`seoMeta.count.${outcome}`)}</dt>
                <dd className="tabular-nums" data-testid={`seo-meta-count-${outcome}`}>
                  {outcomes[outcome]}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      <ImportWarningsList warnings={report.warnings ?? []} as="h4" />

      {report.truncated ? (
        <Alert variant="warning">
          <AlertDescription>
            {t('products.truncated', {
              errors: report.truncated.errors,
              fieldErrors: report.truncated.fieldErrors,
              shown: report.errors.length + (report.fieldErrors?.length ?? 0),
            })}
          </AlertDescription>
        </Alert>
      ) : null}

      <RowErrorsTable errors={report.errors} as="h4" />
      <RefusedCellsTable fieldErrors={report.fieldErrors ?? []} as="h4" />
    </div>
  );
}
