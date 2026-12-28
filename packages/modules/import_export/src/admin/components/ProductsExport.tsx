import { useId, useRef, useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import { ApiError, apiBaseUrl, getBlob } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, InlineStatus, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { errorMessage } from './import-profiles-api.js';

/**
 * The products export with its choice of columns (spec 216, US2; FR-015, FR-018, FR-045; coordinator
 * ruling 2026-12-23, option A; `contracts/products-csv-seo.md` §6). The page renders it only while
 * `seo` is present; with `seo` off there is nothing to choose and the page keeps its plain link.
 *
 * - *Catalog only* is the default and preselected. It sends no `columns`, so it is today's file, byte
 *   for byte, and it is started as a plain download, as before: the browser streams it, however
 *   large the catalog, under the server's file name.
 * - *Catalog and SEO* (`columns=all`) and *SEO only* (`columns=seo`) are read through the kit's
 *   `getBlob`, so an expired session reaches the sign-in listeners and a
 *   `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` is worded on the screen with the partial exports as buttons,
 *   instead of being saved as a file. They carry the SEO columns and a byte order mark, and are
 *   named here (`Content-Disposition` is not readable across origins): `products-catalog-seo-<date>.csv`
 *   and `products-seo-<date>.csv`, with the operator's local date.
 *
 * While a file is prepared the button stays focusable and says so (`aria-disabled`, `aria-busy`); a
 * second press does nothing. One status region, mounted empty, announces the start and the end.
 */

export type ProductsExportColumns = 'catalog' | 'all' | 'seo';

const CHOICES: ReadonlyArray<{ value: ProductsExportColumns; key: string }> = [
  { value: 'catalog', key: 'export.columns.catalog' },
  { value: 'all', key: 'export.columns.all' },
  { value: 'seo', key: 'export.columns.seo' },
];

/** What a failed export left on screen: the sentence and the partial exports it offers. */
interface ExportProblem {
  message: string;
  instead: ProductsExportColumns[];
}

/** `YYYY-MM-DD` of the operator's own day, not of UTC. */
function localDate(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The name of a fetched export: what it holds, and when. */
export function productsExportFileName(columns: 'all' | 'seo', now: Date = new Date()): string {
  return `products-${columns === 'all' ? 'catalog-seo' : 'seo'}-${localDate(now)}.csv`;
}

function clickDownload(href: string, fileName?: string): void {
  const anchor = document.createElement('a');
  anchor.href = href;
  // An empty `download` keeps the server's file name; a blob address needs one of its own.
  anchor.download = fileName ?? '';
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export interface ProductsExportProps {
  /** The export path without a query: `/api/v1/admin/export/products.csv`. */
  path: string;
}

export function ProductsExport({ path }: ProductsExportProps): ReactNode {
  const t = useTranslation('import_export');
  const { tPlural } = useTranslationContext();
  const legendId = useId();
  const name = useId();
  const [columns, setColumns] = useState<ProductsExportColumns>('catalog');
  const [busy, setBusy] = useState(false);
  // The guard a second press meets before React has rendered the first one's state.
  const busyRef = useRef(false);
  const [problem, setProblem] = useState<ExportProblem | null>(null);
  const exportRef = useRef<HTMLButtonElement>(null);
  const status = useInlineStatus();

  const problemOf = (err: unknown, choice: ProductsExportColumns): ExportProblem => {
    if (err instanceof ApiError && err.envelope.error.code === 'IMPORT_EXPORT_TOO_MANY_COLUMNS') {
      const details = (err.envelope.error.details ?? {}) as { columns?: unknown; limit?: unknown };
      const count = Number(details.columns ?? 0);
      const values = { limit: Number(details.limit ?? 500) };
      // FR-018: *Catalog and SEO* too wide offers the two halves; *SEO only* too wide has no smaller
      // SEO file to offer, only the catalog one.
      return choice === 'seo'
        ? { message: tPlural('import_export', 'export.tooManySeoColumns', count, values), instead: ['catalog'] }
        : { message: tPlural('import_export', 'export.tooManyColumns', count, values), instead: ['catalog', 'seo'] };
    }
    return { message: errorMessage(err, t, 'export.error'), instead: [] };
  };

  const run = async (choice: ProductsExportColumns): Promise<void> => {
    if (busyRef.current) return;
    setColumns(choice);
    setProblem(null);
    if (choice === 'catalog') {
      status.clear();
      clickDownload(`${apiBaseUrl}${path}`);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    status.show(t('export.status.started'), 'info');
    try {
      const { blob } = await getBlob(`${path}?columns=${choice}`);
      const url = URL.createObjectURL(blob);
      clickDownload(url, productsExportFileName(choice));
      // Let the click start the download before the address goes.
      setTimeout(() => URL.revokeObjectURL(url), 0);
      status.show(t('export.status.done'));
    } catch (err) {
      // The sentence below says what went wrong; the status has nothing left to say.
      status.clear();
      setProblem(problemOf(err, choice));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="w-full space-y-2">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <fieldset role="radiogroup" aria-labelledby={legendId} className="space-y-1">
          <legend id={legendId} className="text-xs font-medium text-muted-foreground">
            {t('export.columns.legend')}
          </legend>
          <div className="flex flex-wrap gap-x-4">
            {CHOICES.map((choice) => (
              // The label is the hit area (Fitts), at least 44 px tall on touch screens.
              <label key={choice.value} className="flex cursor-pointer items-center gap-2 text-sm max-lg:min-h-11">
                <input
                  type="radio"
                  name={name}
                  value={choice.value}
                  checked={columns === choice.value}
                  disabled={busy}
                  onChange={(): void => {
                    setColumns(choice.value);
                    setProblem(null);
                  }}
                  className="size-4 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
                {t(choice.key)}
              </label>
            ))}
          </div>
        </fieldset>
        <Button
          ref={exportRef}
          type="button"
          variant="outline"
          size="sm"
          className="max-lg:min-h-11"
          // Not `disabled`: the focused button would drop focus to the page (the kit's pattern).
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          onClick={(): void => {
            void run(columns);
          }}
        >
          <Download />
          {busy ? t('export.preparing') : t('exportCsv')}
        </Button>
        {/* Mounted before it has text, so the start and the end are announced (WCAG 2.2 SC 4.1.3). */}
        <InlineStatus {...status.props} data-testid="products-export-status" />
      </div>
      {problem !== null ? (
        <Alert variant="destructive">
          <AlertDescription>
            <div className="flex flex-wrap items-center gap-3">
              {/* Grows to the row, and pushes the buttons below it on a narrow screen. */}
              <span className="grow basis-64">{problem.message}</span>
              {problem.instead.map((choice) => (
                <Button
                  key={choice}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="max-lg:min-h-11"
                  onClick={(): void => {
                    // The sentence and this button go: focus stays on the export it replaced.
                    exportRef.current?.focus();
                    void run(choice);
                  }}
                >
                  {t(choice === 'catalog' ? 'export.instead.catalog' : 'export.instead.seo')}
                </Button>
              ))}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
