import path from 'node:path';
import { createRequire } from 'node:module';
import type {
  TDocumentDefinitions,
  TDocumentInformation,
  TFontDictionary,
  Content,
  TableCell,
  TableLayout,
} from 'pdfmake/interfaces.js';

// pdfmake exports a server-side singleton at its package root that
// already wires the virtual filesystem + URL resolver. `setFonts(...)`
// registers the bundled Roboto family; `createPdf(def).getBuffer()`
// returns a Promise<Buffer>. `@types/pdfmake` declares the same surface
// (`createPdf`, `setFonts`, ...) so we type the singleton with what we
// actually use.
interface PdfMakeOutput {
  getBuffer(): Promise<Buffer>;
}
interface PdfMakeSingleton {
  setFonts(fonts: TFontDictionary): void;
  setUrlAccessPolicy(policy: ((url: string) => boolean) | undefined): void;
  createPdf(def: TDocumentDefinitions): PdfMakeOutput;
}
const requireFromHere = createRequire(import.meta.url);
const pdfMake = requireFromHere('pdfmake') as PdfMakeSingleton;
import type {
  AdminI18nTranslatePort,
  ComparisonOwnerView,
  ComparisonAttributeRow,
  ComparisonDisplayMode,
  ComparisonProductSummary,
} from '@endora-commerce/contracts';
import { pickLocalized, unitPriceDisplayText } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';
import { AssetByteFetcher } from './asset-byte-fetcher.js';
import { filterRowsByMode, imageDataUri, pickOrientation, printedPrice } from './comparison-pdf-shared.js';

/**
 * `ComparisonPdfRenderer` — feature 007 / US4 / T055.
 *
 * Builds a `pdfmake` document definition from a `ComparisonOwnerView`
 * and streams the resulting PDF into an in-memory Buffer that the
 * route handler ships back to the customer.
 *
 * Layout invariants (per `contracts/public-comparisons-pdf.md` and
 * spec FR-017–FR-020):
 *
 *   - Page 1 header: comparison title + active display-mode caption.
 *   - Always-on row (table header): one cell per product, each with
 *     base image (≤ 150×150), name, and price.
 *   - Body rows: rows filtered by the active display mode, with the
 *     `rowClass` styling propagated as a left-border colour.
 *   - Page orientation: landscape when product count ≥ 3, portrait
 *     otherwise (covers spec edge case "PDF on very wide
 *     comparisons"). The `pickOrientation` export is unit-tested in
 *     isolation.
 *   - Image fallback: an unavailable base image is replaced with a
 *     1×1 transparent placeholder bytes constant rather than failing
 *     the export.
 *
 * The class wraps pdfmake behind a single seam so swapping the engine
 * later (constitution amendment, etc.) touches one file.
 */
export class ComparisonPdfRenderer {
  /**
   * pdfmake's singleton is process-global, so we just register fonts on
   * it once the first time a renderer is constructed and reuse the
   * registered set on every subsequent render.
   */
  private static fontsRegistered = false;

  /**
   * `newFetcher` builds the per-render fetcher; the composition passes one
   * holding the assets library's read port, so a library image is read by its
   * id. The default reads URLs only.
   */
  constructor(
    private readonly i18n: Pick<AdminI18nTranslatePort, 'translate'>,
    private readonly newFetcher: () => AssetByteFetcher = () => new AssetByteFetcher(),
  ) {
    if (!ComparisonPdfRenderer.fontsRegistered) {
      pdfMake.setFonts(buildFontDictionary());
      // Refuse every URL pdfmake might want to fetch directly. Image
      // bytes are pre-fetched by `AssetByteFetcher` and embedded as
      // data URIs, so there is never a legitimate need for pdfmake to
      // open a network socket — a strict deny-all also silences the
      // package's "No URL access policy defined" startup warning.
      pdfMake.setUrlAccessPolicy(() => false);
      ComparisonPdfRenderer.fontsRegistered = true;
    }
  }

  /**
   * Render the supplied view to a PDF Buffer. Uses a fresh
   * {@link AssetByteFetcher} per call so per-request caches do not
   * leak across exports. `language` is the export's channel content
   * language, the one the attribute rows are named in (issue #2605).
   */
  async render(
    view: ComparisonOwnerView,
    opts: { fetcher?: AssetByteFetcher; language?: string; channelId?: string; placeholderIndices?: readonly number[] } = {},
  ): Promise<Buffer> {
    const fetcher = opts.fetcher ?? this.newFetcher();
    const def = await this.buildDocumentDefinition(view, fetcher, opts.language, opts.channelId, opts.placeholderIndices);
    return this.bufferiseDocument(def);
  }

  /**
   * Public for tests: returns the assembled document definition object
   * (no PDF stream produced). Tests assert the right column count, row
   * count, and orientation without binding to pdfmake's byte output.
   */
  async buildDocumentDefinition(
    view: ComparisonOwnerView,
    fetcher: AssetByteFetcher,
    language?: string,
    channelId?: string,
    placeholderIndices: readonly number[] = [],
  ): Promise<TDocumentDefinitions> {
    const bundleLanguage = messageLanguageOf(language);
    const translate = (key: string) => this.i18n.translate(
      'comparisons', key, bundleLanguage, undefined,
      channelId === undefined ? undefined : { channel: channelId },
    );
    const [title, modeCaption] = await Promise.all([
      translate('pdf.title'),
      translate(MODE_CAPTION_KEYS[view.displayMode]),
    ]);
    const placeholder = placeholderIndices.length > 0
      ? { columns: new Set(placeholderIndices), name: await translate('pdf.removedProduct') }
      : undefined;
    const visibleRows = filterRowsByMode(view.comparableAttributes, view.displayMode);
    const productImages = await Promise.all(
      view.products.map(async (p) => {
        if (!p.primaryAssetUrl && !p.primaryAssetId) return null;
        const bytes = await fetcher.fetch(p.primaryAssetUrl ?? '', p.primaryAssetId);
        return imageDataUri(bytes);
      }),
    );

    const priceWords = { net: await translate('pdf.price.net'), gross: await translate('pdf.price.gross') };
    const headerRow = buildHeaderRow(view.products, productImages, priceWords, placeholder);
    const bodyRows = visibleRows.map((row) => buildBodyRow(row, language ?? null));

    const tableBody: TableCell[][] = [headerRow, ...bodyRows];
    const columnWidths = ['*', ...view.products.map(() => '*')] as Array<string | number>;

    const orientation = pickOrientation(view.products.length);
    const info: TDocumentInformation = {
      title,
      creator: 'B2B Platform',
      producer: 'pdfmake',
    };

    return {
      info,
      pageSize: 'A4',
      pageOrientation: orientation,
      pageMargins: [32, 40, 32, 40],
      defaultStyle: { fontSize: 10, font: 'Roboto' },
      content: [
        {
          text: title,
          style: 'h1',
        },
        {
          text: modeCaption,
          style: 'caption',
          margin: [0, 0, 0, 12],
        },
        {
          table: {
            headerRows: 1,
            widths: columnWidths,
            body: tableBody,
          },
          layout: COMPARE_TABLE_LAYOUT,
        } satisfies Content,
      ],
      styles: {
        h1: { fontSize: 16, bold: true, margin: [0, 0, 0, 4] },
        caption: { fontSize: 10, italics: true, color: '#555' },
        productName: { fontSize: 11, bold: true },
        productPrice: { fontSize: 10, color: '#333' },
        attrLabel: { fontSize: 10, bold: true },
        attrValue: { fontSize: 10 },
        common: { color: '#155724' },
        different: { color: '#721c24' },
      },
    };
  }

  private async bufferiseDocument(def: TDocumentDefinitions): Promise<Buffer> {
    return pdfMake.createPdf(def).getBuffer();
  }
}

// ---------------------------------------------------------------------------
// Pure helpers — exported for unit testing.
// ---------------------------------------------------------------------------

const MODE_CAPTION_KEYS: Record<ComparisonDisplayMode, string> = {
  all: 'pdf.mode.all',
  common: 'pdf.mode.common',
  differences: 'pdf.mode.differences',
};

// `pickOrientation` and `filterRowsByMode` live in `comparison-pdf-shared.ts`
// since feature 152 — the template engine's comparison blocks use them too —
// and are re-exported here for this renderer's existing callers.
export { filterRowsByMode, pickOrientation };

function buildHeaderRow(
  products: ComparisonProductSummary[],
  images: Array<string | null>,
  priceWords: { net: string; gross: string },
  placeholder?: { columns: ReadonlySet<number>; name: string },
): TableCell[] {
  const head: TableCell = { text: '', style: 'attrLabel' };
  const cells: TableCell[] = products.map((p, idx) => {
    const stack: Content[] = [];
    const dataUri = images[idx];
    if (dataUri) {
      stack.push({ image: dataUri, fit: [120, 120], alignment: 'center' });
    }
    stack.push({ text: placeholder?.columns.has(idx) ? placeholder.name : p.name, style: 'productName', alignment: 'center' });
    const price = printedPrice(p);
    stack.push({
      // A unit price: its significant places, up to four (owner ruling of 2026-10-25).
      text: price ? `${unitPriceDisplayText(price.amount)} ${price.currency}${price.kind ? ` ${priceWords[price.kind]}` : ''}` : '—',
      style: 'productPrice',
      alignment: 'center',
    });
    return { stack };
  });
  return [head, ...cells];
}

function buildBodyRow(row: ComparisonAttributeRow, language: string | null): TableCell[] {
  // Issue #2605 — the row's label in the export language: the exact tag, its primary language,
  // English, then any label the row has (`pickLocalized`); English first without a language.
  const labelCell: TableCell = {
    text: pickLocalized(row.label, language),
    style: ['attrLabel', row.rowClass],
  };
  const cells: TableCell[] = row.values.map((v) => ({
    text: v ?? '—',
    style: ['attrValue', row.rowClass],
  }));
  return [labelCell, ...cells];
}


/**
 * Resolves the bundled Roboto font set that ships with `pdfmake` so we
 * do not depend on a separate font-asset pipeline for the renderer.
 */
function buildFontDictionary(): TFontDictionary {
  // pdfmake/.../fonts/Roboto/* — the path is stable across the package's
  // releases. Use `requireFromHere` (createRequire-wrapped) because the
  // backend runs as an ES module and bare `require` is not defined in
  // that scope.
  const fontsDir = requireFromHere.resolve('pdfmake/package.json').replace(
    /package\.json$/,
    `fonts${path.sep}Roboto${path.sep}`,
  );
  return {
    Roboto: {
      normal: `${fontsDir}Roboto-Regular.ttf`,
      bold: `${fontsDir}Roboto-Medium.ttf`,
      italics: `${fontsDir}Roboto-Italic.ttf`,
      bolditalics: `${fontsDir}Roboto-MediumItalic.ttf`,
    },
  };
}

/** Subtle row-separator borders + soft fill on common rows. */
const COMPARE_TABLE_LAYOUT: TableLayout = {
  hLineWidth: (i: number): number => (i === 0 || i === 1 ? 1 : 0.5),
  vLineWidth: (): number => 0.5,
  hLineColor: (): string => '#ccc',
  vLineColor: (): string => '#ccc',
  paddingTop: (): number => 6,
  paddingBottom: (): number => 6,
  paddingLeft: (): number => 8,
  paddingRight: (): number => 8,
};
