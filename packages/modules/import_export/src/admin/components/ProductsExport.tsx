import { useId, useRef, useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import type { ErrorEnvelope } from '@endora-commerce/contracts';
import { Alert, AlertDescription, Button } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * The products export with its choice of columns (spec 216, US2; FR-015, FR-018, FR-045; coordinator
 * ruling 2026-12-23, option A; `contracts/products-csv-seo.md` §6). The page renders it only while
 * `seo` is present; with `seo` off there is nothing to choose and the page keeps its plain link.
 *
 * - *Catalog only* is the default and preselected. It sends no `columns`, so it is today's file, byte
 *   for byte, and it is started as a plain download, as before: the browser streams it, however
 *   large the catalog.
 * - *Catalog and SEO* (`columns=all`) and *SEO only* (`columns=seo`) are fetched, so a
 *   `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` can be worded on the screen with the partial exports as
 *   buttons, instead of being saved as a file. They carry the SEO columns and a byte order mark.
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

/** The file name the server gave in `Content-Disposition`, else `products.csv`. */
function fileNameOf(response: Response): string {
  const match = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '');
  return match?.[1] ?? 'products.csv';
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
  /** The export address without a query: `…/api/v1/admin/export/products.csv`. */
  href: string;
}

export function ProductsExport({ href }: ProductsExportProps): ReactNode {
  const t = useTranslation('import_export');
  const legendId = useId();
  const name = useId();
  const [columns, setColumns] = useState<ProductsExportColumns>('catalog');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ExportProblem | null>(null);
  const exportRef = useRef<HTMLButtonElement>(null);

  const run = async (choice: ProductsExportColumns): Promise<void> => {
    setColumns(choice);
    setProblem(null);
    if (choice === 'catalog') {
      clickDownload(href);
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`${href}?columns=${choice}`, { credentials: 'include' });
      if (!response.ok) {
        const envelope = (await response.json().catch(() => null)) as ErrorEnvelope | null;
        setProblem(problemOf(envelope, choice));
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      clickDownload(url, fileNameOf(response));
      // Let the click start the download before the address goes.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      setProblem({ message: t('export.error'), instead: [] });
    } finally {
      setBusy(false);
    }
  };

  const problemOf = (envelope: ErrorEnvelope | null, choice: ProductsExportColumns): ExportProblem => {
    const error = envelope?.error;
    if (error?.code === 'IMPORT_EXPORT_TOO_MANY_COLUMNS') {
      const details = (error.details ?? {}) as { columns?: unknown; limit?: unknown };
      const values = { columns: Number(details.columns ?? 0), limit: Number(details.limit ?? 500) };
      // FR-018: *Catalog and SEO* too wide offers the two halves; *SEO only* too wide has no smaller
      // SEO file to offer, only the catalog one.
      return choice === 'seo'
        ? { message: t('export.tooManySeoColumns', values), instead: ['catalog'] }
        : { message: t('errors.IMPORT_EXPORT_TOO_MANY_COLUMNS', values), instead: ['catalog', 'seo'] };
    }
    return { message: error?.message ? `${t('export.error')} ${error.message}` : t('export.error'), instead: [] };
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
          disabled={busy}
          aria-busy={busy ? true : undefined}
          onClick={(): void => {
            void run(columns);
          }}
        >
          <Download />
          {busy ? t('export.preparing') : t('exportCsv')}
        </Button>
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
                  disabled={busy}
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
