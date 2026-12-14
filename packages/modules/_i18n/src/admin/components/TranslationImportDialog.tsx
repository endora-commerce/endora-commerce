import { useId, useState, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import {
  ImportTranslationsRefusedDetailsSchema,
  TRANSLATION_CSV_FILE_REFUSALS,
  TRANSLATION_CSV_MAX_BYTES,
  TRANSLATION_CSV_MAX_ROWS,
  type TranslationCsvFileRefusal,
  type TranslationImportFinding,
  type TranslationImportReport,
} from '@endora-commerce/contracts';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription, Badge, Button, Label } from '@endora-commerce/admin-kit/ui';
import { importTranslationsCsv } from '../api.js';
import { countLabel, type Translate } from '../lib/labels.js';

/**
 * Importing translation overrides from a CSV file (spec 206 WP-9, #2425; T092,
 * FR-070).
 *
 * Choosing a file checks it on the server at once — a dry run, which writes
 * nothing — and shows the counts and every finding with its row as a
 * spreadsheet numbers it. *Import* is offered only for a file with changes and
 * no error; it sends the same text again, and the server writes every change
 * or none. A text changed by someone else since the export is refused there
 * (`VERSION_CONFLICT`), and the findings of that refusal replace the check's.
 *
 * The file is read with `File.text()` and sent as text, not decoded strictly
 * here: bytes that are not UTF-8 become U+FFFD, which the server refuses as
 * `csv_encoding` — one check, the same for this dialog and any other client.
 */

const MAX_MEGABYTES = Math.round(TRANSLATION_CSV_MAX_BYTES / (1024 * 1024));

/** The validation codes whose editor sentence names context a file row does not carry. */
const IMPORT_SENTENCES = new Set(['PLACEHOLDER_UNKNOWN', 'MARKUP_NOT_ALLOWED', 'TAG_SET_MISMATCH']);
const ROW_CODES = new Set([
  'SURFACE_UNSUPPORTED',
  'KEY_UNKNOWN',
  'LANGUAGE_DISABLED',
  'CHANNEL_UNKNOWN',
  'FORM_UNKNOWN',
  'ROW_DUPLICATE',
  'REVISION_INVALID',
  'VERSION_CONFLICT',
]);

type Phase =
  | { readonly kind: 'choose'; readonly problem: string | null }
  | { readonly kind: 'checking' }
  | { readonly kind: 'checked'; readonly csv: string; readonly report: TranslationImportReport }
  | { readonly kind: 'importing'; readonly csv: string; readonly report: TranslationImportReport }
  | { readonly kind: 'imported'; readonly report: TranslationImportReport };

/** One finding as a sentence. */
function reasonOf(t: Translate, finding: TranslationImportFinding): string {
  const params = { placeholder: finding.placeholder === undefined ? '' : `{${finding.placeholder}}`, tag: finding.tag ?? '' };
  // Since the storefront surface imports too, an unknown surface is told which ones exist.
  if (finding.code === 'SURFACE_UNSUPPORTED') return t('translations.import.finding.surfaceUnknown');
  if (ROW_CODES.has(finding.code) || IMPORT_SENTENCES.has(finding.code)) return t(`translations.import.finding.${finding.code}`, params);
  return t(`translations.finding.${finding.code}`, params);
}

/** The sentence of a file refused as a whole; a missing column also says which separators are read. */
function fileRefusalKey(code: TranslationCsvFileRefusal): string {
  return code === 'csv_columns_missing' ? 'translations.import.file.columnsMissing' : `translations.import.file.${code}`;
}

/** A refused request's message: a file-level refusal by its code, else the server's. */
function refusalOf(t: Translate, err: unknown, language: string): { findings: TranslationImportFinding[] } | { message: string } {
  if (err instanceof ApiError) {
    const details = err.envelope.error.details as Record<string, unknown> | undefined;
    if (err.envelope.error.code === 'TRANSLATION_OVERRIDE_INVALID') {
      const parsed = ImportTranslationsRefusedDetailsSchema.safeParse(details);
      if (parsed.success) return { findings: parsed.data.findings };
    }
    // A file refused as a whole: `VALIDATION_FAILED` with `details.code` (400, 413).
    const code = details?.['code'];
    if (typeof code === 'string' && (TRANSLATION_CSV_FILE_REFUSALS as readonly string[]).includes(code)) {
      const columns = Array.isArray(details?.['columns']) ? (details['columns'] as unknown[]).map(String) : [];
      const maxRows = typeof details?.['maxRows'] === 'number' ? details['maxRows'] : TRANSLATION_CSV_MAX_ROWS;
      return {
        message: t(fileRefusalKey(code as TranslationCsvFileRefusal), {
          columns: columns.join(', '),
          max: code === 'csv_too_many_rows' ? new Intl.NumberFormat(language).format(maxRows) : MAX_MEGABYTES,
        }),
      };
    }
    // A body over the route's limit is refused before the file is read.
    if (err.status === 413) return { message: t('translations.import.tooLarge', { max: MAX_MEGABYTES }) };
    return { message: err.envelope.error.message };
  }
  return { message: t('translations.import.error') };
}

function Findings(props: {
  t: Translate;
  findings: readonly TranslationImportFinding[];
  channelName: (id: string) => string;
}): ReactNode {
  const { t, findings, channelName } = props;
  if (findings.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="mb-2 text-start font-medium">{t('translations.import.findings')}</caption>
        <thead>
          <tr className="border-b text-start">
            <th scope="col" className="py-1 pe-3 text-start font-medium">
              {t('translations.import.column.row')}
            </th>
            <th scope="col" className="py-1 pe-3 text-start font-medium">
              {t('translations.import.column.key')}
            </th>
            <th scope="col" className="py-1 pe-3 text-start font-medium">
              {t('translations.import.column.language')}
            </th>
            <th scope="col" className="py-1 pe-3 text-start font-medium">
              {t('translations.import.column.scope')}
            </th>
            <th scope="col" className="py-1 pe-3 text-start font-medium">
              {t('translations.import.column.form')}
            </th>
            <th scope="col" className="py-1 pe-3 text-start font-medium">
              {t('translations.import.column.column')}
            </th>
            <th scope="col" className="py-1 text-start font-medium">
              {t('translations.import.column.problem')}
            </th>
          </tr>
        </thead>
        <tbody>
          {findings.map((finding, index) => (
            <tr key={`${finding.row}-${finding.code}-${finding.form ?? ''}-${index}`} className="border-b align-top">
              <td className="py-1 pe-3 tabular-nums">{finding.row}</td>
              <td className="py-1 pe-3">
                <span className="break-all font-mono text-xs">{finding.key ?? ''}</span>
                {finding.namespace !== undefined ? (
                  <span className="block break-all font-mono text-xs text-muted-foreground">{finding.namespace}</span>
                ) : null}
              </td>
              <td className="py-1 pe-3 font-mono text-xs">{finding.language ?? ''}</td>
              <td className="py-1 pe-3">
                {finding.salesChannelId === undefined
                  ? ''
                  : finding.salesChannelId === null
                    ? t('translations.scope.instance')
                    : channelName(finding.salesChannelId)}
              </td>
              <td className="py-1 pe-3">{finding.form !== undefined ? t(`translations.editor.form.${finding.form}`) : ''}</td>
              <td className="py-1 pe-3 font-mono text-xs">{finding.column ?? ''}</td>
              <td className="py-1">
                <Badge variant={finding.severity === 'error' ? 'destructive' : 'warning'} className="me-2">
                  {t(`translations.import.severity.${finding.severity}`)}
                </Badge>
                <span>{reasonOf(t, finding)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TranslationImportDialog(props: {
  readonly onClose: () => void;
  readonly onImported: () => void;
  /** A sales channel's name, for a finding at a channel; the id when it is not known. */
  readonly channelName: (id: string) => string;
}): ReactNode {
  const t = useTranslation('core');
  const { language: uiLanguage } = useTranslationContext();
  const id = useId();
  const [phase, setPhase] = useState<Phase>({ kind: 'choose', problem: null });

  const check = async (file: File): Promise<void> => {
    if (file.size > TRANSLATION_CSV_MAX_BYTES) {
      setPhase({ kind: 'choose', problem: t('translations.import.tooLarge', { max: MAX_MEGABYTES }) });
      return;
    }
    setPhase({ kind: 'checking' });
    try {
      const csv = await file.text();
      const report = await importTranslationsCsv(csv, { dryRun: true });
      setPhase({ kind: 'checked', csv, report });
    } catch (err) {
      const refusal = refusalOf(t, err, uiLanguage);
      setPhase({ kind: 'choose', problem: 'message' in refusal ? refusal.message : t('translations.import.error') });
    }
  };

  const confirm = async (csv: string, report: TranslationImportReport): Promise<void> => {
    setPhase({ kind: 'importing', csv, report });
    try {
      const done = await importTranslationsCsv(csv, { dryRun: false });
      setPhase({ kind: 'imported', report: done });
      props.onImported();
    } catch (err) {
      const refusal = refusalOf(t, err, uiLanguage);
      if ('findings' in refusal) {
        const errors = refusal.findings.filter((finding) => finding.severity === 'error');
        setPhase({
          kind: 'checked',
          csv,
          report: { ...report, rowsWithErrors: new Set(errors.map((finding) => finding.row)).size, findings: refusal.findings },
        });
      } else {
        setPhase({ kind: 'choose', problem: refusal.message });
      }
    }
  };

  const busy = phase.kind === 'checking' || phase.kind === 'importing';
  const report = phase.kind === 'checked' || phase.kind === 'importing' || phase.kind === 'imported' ? phase.report : null;
  const blocked = report !== null && phase.kind !== 'imported' && report.findings.some((finding) => finding.severity === 'error');
  const nothing = report !== null && phase.kind !== 'imported' && !blocked && report.overridesChanged === 0;
  const number = (value: number): string => new Intl.NumberFormat(uiLanguage).format(value);

  const footer = (
    <>
      <Button type="button" variant="outline" onClick={props.onClose} disabled={busy}>
        {t(phase.kind === 'imported' ? 'translations.import.close' : 'translations.import.cancel')}
      </Button>
      {report !== null && phase.kind !== 'imported' ? (
        <Button type="button" variant="outline" onClick={(): void => setPhase({ kind: 'choose', problem: null })} disabled={busy}>
          {t('translations.import.chooseAnother')}
        </Button>
      ) : null}
      {(phase.kind === 'checked' || phase.kind === 'importing') && !blocked && !nothing ? (
        <Button
          type="button"
          onClick={(): void => void confirm(phase.csv, phase.report)}
          disabled={busy}
          aria-busy={phase.kind === 'importing'}
        >
          <Upload aria-hidden="true" />
          {phase.kind === 'importing'
            ? t('translations.import.importing')
            : countLabel(t, 'translations.import.confirm', phase.report.overridesChanged, uiLanguage)}
        </Button>
      ) : null}
    </>
  );

  return (
    <ModalDialog title={t('translations.import.title')} onClose={props.onClose} busy={busy} footer={footer}>
      <div className="max-h-[70vh] space-y-4 overflow-y-auto text-sm">
        {report === null ? (
          <div className="space-y-1">
            <Label htmlFor={`${id}-file`}>{t('translations.import.file')}</Label>
            <input
              id={`${id}-file`}
              type="file"
              accept=".csv,text/csv"
              aria-describedby={`${id}-file-help`}
              className="block w-full text-sm"
              disabled={busy}
              onChange={(event): void => {
                const file = event.target.files?.[0];
                if (file !== undefined) void check(file);
              }}
            />
            <p id={`${id}-file-help`} className="text-xs text-muted-foreground">
              {t('translations.import.fileHelp', { max: MAX_MEGABYTES })}
            </p>
            {phase.kind === 'checking' ? <p className="text-muted-foreground">{t('translations.import.checking')}</p> : null}
          </div>
        ) : (
          <>
            <ul aria-label={t('translations.import.result')} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              {(
                [
                  ['translations.import.rowsRead', report.rowsRead],
                  [phase.kind === 'imported' ? 'translations.import.changedDone' : 'translations.import.changed', report.overridesChanged],
                  ['translations.import.unchanged', report.overridesUnchanged],
                  ['translations.import.rowsWithErrors', report.rowsWithErrors],
                ] as const
              ).map(([label, value]) => (
                <li key={label} className="contents">
                  <span>{t(label)}</span>
                  <span className="text-end tabular-nums">{number(value)}</span>
                </li>
              ))}
            </ul>
            {blocked ? (
              <p className="font-medium">
                {t('translations.import.blocked')}
              </p>
            ) : null}
            {nothing ? <p className="text-muted-foreground">{t('translations.import.nothing')}</p> : null}
            <Findings t={t} findings={report.findings} channelName={props.channelName} />
          </>
        )}
        {phase.kind === 'choose' && phase.problem !== null ? (
          <Alert variant="destructive">
            <AlertDescription>{phase.problem}</AlertDescription>
          </Alert>
        ) : null}
        {/* The outcome is announced; a finished import's is also the visible confirmation. */}
        <p role="status" className={phase.kind === 'imported' ? 'font-medium' : 'sr-only'}>
          {phase.kind === 'checked'
            ? t(blocked ? 'translations.import.checkedBlocked' : 'translations.import.checked')
            : phase.kind === 'imported'
              ? countLabel(t, 'translations.import.done', phase.report.overridesChanged, uiLanguage)
              : ''}
        </p>
      </div>
    </ModalDialog>
  );
}
