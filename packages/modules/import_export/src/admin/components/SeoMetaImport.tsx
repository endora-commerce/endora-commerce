import { useEffect, useRef, useState, type ChangeEvent, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FileSearch } from 'lucide-react';
import type { ImportExportImportReport } from '@endora-commerce/contracts';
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
import { ImportWarningsList, RefusedCellsTable, RowErrorsTable } from './ImportReportLists.js';

/**
 * The SEO metadata sheet's import in the centre (`specs/216-seo-metadata-import-export/` US4, T093;
 * `contracts/seo-meta-sheet.md` §1, §6, §7; `contracts/admin-api.md` §1, §3).
 *
 * The file is checked first — `POST /api/v1/admin/import/seo-meta?dryRun=true` with the file's own
 * bytes as `text/csv`, so the server's strict UTF-8 decode sees what the file holds — and the
 * operator reads the counts by outcome, the refused rows and cells and the warnings before **Apply**
 * posts the same file for real. Refused rows and cells are left out and the rest applies, so
 * re-uploading the corrected refused rows alone is safe. An applied import that changed anything is
 * undone on the SEO screen, under Recent imports, which the status line links to.
 *
 * The report is the centre's `ImportReport` (§6): row numbers as a spreadsheet shows them, the
 * whole `outcomes`, and `importId` — `null` on a check or when nothing changed.
 *
 * **Focus** (design audit T099): no control the operator is on is ever `disabled` while a request
 * runs — that drops focus to the page. They are `aria-disabled`, and `busyRef` refuses a second
 * press. Once a step removes them, focus moves to what replaced them: the result heading after
 * Apply, the file control after Discard.
 */

/** The counts, in the order the report lists them (`seoMetaImportOutcomesSchema`). */
const OUTCOMES = ['created', 'updated', 'removed', 'unchanged', 'refused'] as const;

/**
 * The centre's report, as the sheet answers it: the schema keeps `outcomes` and `importId` optional
 * for the other entities, and the sheet always sends both (`importId` `null` when nothing was written).
 */
type SeoMetaImportReport = Omit<ImportExportImportReport, 'outcomes' | 'importId'> & {
  readonly outcomes: NonNullable<ImportExportImportReport['outcomes']>;
  readonly importId: string | null;
};

/** Where an applied sheet is undone (`seo`'s screen; the anchor of its Recent imports). */
const RECENT_IMPORTS = '/seo#recent-imports';

/** `?fileName=` takes 1 – 255 characters once trimmed (`seoMetaImportQuerySchema`). */
const FILE_NAME_MAX = 255;

/**
 * The name as `?fileName=` takes it: trimmed as the server trims it, then cut to at most 255 UTF-16
 * units — the server's schema counts code points and its Command cuts by `slice`, so a name within
 * 255 units passes both whole — never between the halves of a surrogate pair. `undefined` for a name
 * that is empty once trimmed: the import is then sent without one, rather than refused.
 */
function fileNameParam(name: string): string | undefined {
  const trimmed = name.trim();
  if (trimmed === '') return undefined;
  if (trimmed.length <= FILE_NAME_MAX) return trimmed;
  const last = trimmed.charCodeAt(FILE_NAME_MAX - 1);
  const splitsPair = last >= 0xd800 && last <= 0xdbff;
  return trimmed.slice(0, splitsPair ? FILE_NAME_MAX - 1 : FILE_NAME_MAX);
}

export function SeoMetaImport(): ReactNode {
  const t = useTranslation('import_export');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [pending, setPending] = useState<{ file: File; report: SeoMetaImportReport } | null>(null);
  const [applied, setApplied] = useState<SeoMetaImportReport | null>(null);
  // An error belongs to the step that produced it: a failed check under the file control, a
  // failed apply beside Apply, where the checked file is still waiting.
  const [requestError, setRequestError] = useState<{ step: 'check' | 'apply'; message: string } | null>(null);
  const status = useInlineStatus();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);
  /** Where focus goes once the step that removed the focused control has rendered. */
  const [focusNext, setFocusNext] = useState<'result' | 'file' | null>(null);

  useEffect(() => {
    if (focusNext === null) return;
    (focusNext === 'result' ? resultHeadingRef.current : fileInputRef.current)?.focus();
    setFocusNext(null);
  }, [focusNext]);

  const post = (file: File, dryRun: boolean): Promise<{ data: SeoMetaImportReport }> => {
    const qs = new URLSearchParams({ dryRun: dryRun ? 'true' : 'false' });
    const fileName = fileNameParam(file.name);
    if (fileName !== undefined) qs.set('fileName', fileName);
    return apiClient.post<{ data: SeoMetaImportReport }>(`/api/v1/admin/import/seo-meta?${qs.toString()}`, file, {
      headers: { 'Content-Type': 'text/csv' },
    });
  };

  const anyRefusal = (report: SeoMetaImportReport): boolean =>
    report.outcomes.refused > 0 || (report.fieldErrors?.length ?? 0) > 0;

  /** Runs one request at a time; a press or a pick while one runs does nothing. */
  const exclusive = async (run: () => Promise<void>): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await run();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const onFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busyRef.current) return;
    await exclusive(async () => {
      setPending(null);
      setApplied(null);
      setRequestError(null);
      status.clear();
      try {
        const res = await post(file, true);
        setPending({ file, report: res.data });
        status.show(
          t('seoMeta.checked', { count: res.data.imported, refused: res.data.outcomes.refused }),
          anyRefusal(res.data) ? 'warning' : 'info',
        );
      } catch (err) {
        setRequestError({ step: 'check', message: errorMessage(err, t, 'error.import') });
      }
    });
  };

  const apply = (): Promise<void> =>
    exclusive(async () => {
      if (pending === null) return;
      setRequestError(null);
      try {
        const res = await post(pending.file, false);
        setPending(null);
        setApplied(res.data);
        if (res.data.imported === 0 && !anyRefusal(res.data)) status.show(t('seoMeta.appliedNothing'), 'info');
        else
          status.show(
            t('seoMeta.applied', { count: res.data.imported, refused: res.data.outcomes.refused }),
            anyRefusal(res.data) ? 'warning' : 'success',
          );
        setFocusNext('result');
      } catch (err) {
        setRequestError({ step: 'apply', message: errorMessage(err, t, 'error.import') });
      }
    });

  const discard = (): void => {
    if (busyRef.current) return;
    setPending(null);
    setRequestError(null);
    status.clear();
    setFocusNext('file');
  };

  /** A press on a busy control is refused here: it stays focusable (`aria-disabled`), not `disabled`. */
  const refuseWhileBusy = (event: MouseEvent): void => {
    if (busyRef.current) event.preventDefault();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          asChild
          size="sm"
          variant={pending === null ? 'default' : 'outline'}
          className={cn(
            'max-lg:min-h-11 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2',
            busy ? 'cursor-wait opacity-70' : 'cursor-pointer',
          )}
        >
          <label className="relative" aria-busy={busy && pending === null ? true : undefined}>
            <FileSearch />
            {busy && pending === null ? t('seoMeta.checking') : t('seoMeta.checkFile')}
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              aria-disabled={busy || undefined}
              onClick={refuseWhileBusy}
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

      {/* The next step sits right after the sentence that names the result (audit 7). */}
      {applied !== null && typeof applied.importId === 'string' ? (
        <p className="text-sm">
          <Link to={RECENT_IMPORTS} className="text-primary underline underline-offset-2">
            {t('seoMeta.undoLink')}
          </Link>
        </p>
      ) : null}

      {pending !== null ? (
        // The heading names the file the report belongs to: a file picked while a check runs is
        // ignored, so the operator must be able to see which one Apply will post (code review, round 3).
        <EditorSection
          as="h3"
          title={t('seoMeta.review.title', { file: pending.file.name })}
          className="border-t pt-3"
        >
          <p className="text-sm text-muted-foreground">{t('seoMeta.review.scope')}</p>
          <Report report={pending.report} dryRun />
          {requestError?.step === 'apply' ? (
            <Alert variant="destructive">
              <AlertDescription>{requestError.message}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              className="max-lg:min-h-11"
              aria-disabled={busy || undefined}
              onClick={discard}
            >
              {t('seoMeta.cancel')}
            </Button>
            <Button
              type="button"
              className="max-lg:min-h-11"
              aria-disabled={busy || undefined}
              aria-busy={busy || undefined}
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
        <section aria-labelledby="seo-meta-import-result" className="space-y-3 border-t pt-3">
          <h3
            ref={resultHeadingRef}
            id="seo-meta-import-result"
            tabIndex={-1}
            className="text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('seoMeta.result.title')}
          </h3>
          <Report report={applied} dryRun={false} />
        </section>
      ) : null}
    </div>
  );
}

function Report({ report, dryRun }: { readonly report: SeoMetaImportReport; readonly dryRun: boolean }): ReactNode {
  const t = useTranslation('import_export');
  const tense = dryRun ? 'check' : 'applied';
  return (
    <div className="space-y-3">
      {/* The group names the counts; the list itself keeps its own semantics (`dt` / `dd`). */}
      <div role="group" aria-label={t('seoMeta.counts')}>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3 lg:grid-cols-5">
          {OUTCOMES.map((outcome) => (
            <div key={outcome}>
              <dt className="text-muted-foreground">
                {dryRun ? t(`seoMeta.count.${outcome}`) : t(`seoMeta.countApplied.${outcome}`)}
              </dt>
              <dd className="tabular-nums" data-testid={`seo-meta-count-${outcome}`}>
                {report.outcomes[outcome]}
              </dd>
            </div>
          ))}
        </dl>
      </div>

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

      {/* The sheet leaves a refused row or cell out and applies the rest (§7): the lists say so. */}
      <RowErrorsTable errors={report.errors} as="h4" title={t(`seoMeta.rowErrors.title.${tense}`)} />
      <RefusedCellsTable fieldErrors={report.fieldErrors ?? []} as="h4" title={t(`seoMeta.fieldErrors.title.${tense}`)} />
    </div>
  );
}
