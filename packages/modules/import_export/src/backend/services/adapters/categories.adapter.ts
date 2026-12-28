import {
  ERROR_CODES,
  categoryUrlKeySchema,
  decodeCsvScopedCell,
  encodeCsvScopedCell,
  normaliseCategoryUrlKey,
  readCsvCell,
  toScopeChannel,
  type BulkImportReport,
  type BulkImportRowError,
  type CatalogCategoryRecord,
  type CategoryImportRow,
  type CategoryImportUrlKey,
} from '@endora-commerce/contracts';
import { ImportFileError, type ImportExportAdapter, type ImportExportPorts } from '../adapter.js';
import {
  channelsByCode,
  resolveScopeColumn,
  scopeColumnKey,
  scopeColumnPattern,
  type GrammarChannel,
} from './products-csv-grammar.js';

/**
 * Categories import/export. The CSV uses `parent_slug` to keep a parent
 * reference human-readable; an empty value means "root". Categories are
 * processed in the order they appear, so spreadsheets must list parents
 * before their children.
 *
 * Feature 068 — `is_active` rides along in both directions so a round-trip
 * through a spreadsheet does not silently re-publish a hidden category. An
 * absent or empty cell leaves the stored value alone (and defaults to active
 * on create), which keeps older exports importable.
 *
 * Feature 075 / D-74 — the rows are `catalog`'s, so `catalog` applies them.
 * What is left here is the CSV vocabulary: which columns exist, how a cell
 * becomes a field, and which cell is malformed. "Unknown parent_slug" is not in
 * that list — it is an answer only the catalogue has.
 *
 * Feature 214 (`specs/214-category-url-keys/contracts/csv-format.md`, ruling OQ-3) — the URL keys.
 * `slug` is the Global key, and a bare `urlKey` column is its alias (both in one file refuse it).
 * `id` is exported always; on import a row with an `id` is matched by it, so a changed `slug`
 * renames the Global key. One `urlKey@<channel code>` column per sales channel and one
 * `urlKey@<channel code>/<language>` per channel language carry the category's **own** keys, in
 * the products file's grammar (`products-csv-grammar.ts`): an unknown channel, a language the
 * channel does not offer or a scope named twice refuses the file. A key cell sets the key
 * (normalised: NFC, lower case), `INHERIT` removes the own key, an empty cell changes nothing and
 * `NULL` is a row error — a key is never null. The export writes an empty cell where the category
 * inherits, so a file imported unchanged writes nothing.
 */

const FIXED_EXPORT_HEADER = ['id', 'slug', 'parent_slug', 'sort_order', 'name_en', 'is_active'] as const;
/** The Global key's alias column (ruling OQ-3). */
const URL_KEY_ALIAS = 'urlKey';
const URL_KEY_COLUMN = scopeColumnPattern('urlKey');

interface KeyColumn {
  header: string;
  channelId: string;
  languageCode: string | null;
}

/** The URL-key columns, channels by code, each channel's column followed by its languages in channel order. */
function keyColumnsOf(channels: readonly GrammarChannel[]): KeyColumn[] {
  return [...channels]
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .flatMap((channel) => [
      { header: `urlKey@${channel.code}`, channelId: channel.id, languageCode: null },
      ...channel.languages.map((languageCode) => ({ header: `urlKey@${channel.code}/${languageCode}`, channelId: channel.id, languageCode })),
    ]);
}

/** The `urlKey@…` headers of a file, resolved; any one outside the grammar refuses the file. */
function parseKeyColumns(header: readonly string[], channels: readonly GrammarChannel[]): KeyColumn[] {
  const errors: string[] = [];
  const columns: KeyColumn[] = [];
  const seen = new Map<string, string>();
  const byCode = channelsByCode(channels);
  if (header.includes('slug') && header.includes(URL_KEY_ALIAS)) {
    errors.push(`${URL_KEY_ALIAS}: names the same column as "slug" (duplicate column)`);
  }
  for (const name of header) {
    if (!name.startsWith('urlKey@')) continue;
    const match = URL_KEY_COLUMN.exec(name);
    if (match === null) {
      errors.push(`${name.slice(0, 120)}: not a column of the categories file`);
      continue;
    }
    const resolved = resolveScopeColumn(name, match[1]!, match[2], byCode);
    if (!resolved.ok) {
      errors.push(resolved.error);
      continue;
    }
    const key = scopeColumnKey('urlKey', resolved.channel.id, resolved.languageCode);
    const previous = seen.get(key);
    if (previous !== undefined) {
      errors.push(`${name}: names the same column as "${previous}" (duplicate column)`);
      continue;
    }
    seen.set(key, name);
    columns.push({ header: name, channelId: resolved.channel.id, languageCode: resolved.languageCode });
  }
  if (errors.length > 0) throw new ImportFileError('categories', errors);
  return columns;
}

/** One key cell: no change, a write, or the row error it is (`csv-format.md` § *Cells*). */
function readKeyCell(column: KeyColumn, raw: string): { kind: 'no_change' } | { kind: 'write'; write: CategoryImportUrlKey } | { kind: 'error'; reason: string } {
  const cell = decodeCsvScopedCell(raw.trim(), { column: 'text' });
  if (cell.kind === 'no_change') return { kind: 'no_change' };
  const at = { channelId: column.channelId, languageCode: column.languageCode, column: column.header };
  if (cell.kind === 'inherit') return { kind: 'write', write: { ...at, key: null } };
  if (cell.kind === 'empty') return { kind: 'error', reason: `${column.header}: a URL key is never NULL — write INHERIT to remove the key` };
  const key = normaliseCategoryUrlKey(cell.text);
  if (!categoryUrlKeySchema.safeParse(key).success) {
    return { kind: 'error', reason: `${column.header}: a URL key must be lower-case words joined by hyphens, at most 160 characters` };
  }
  return { kind: 'write', write: { ...at, key } };
}

export function categoriesAdapter(ports: ImportExportPorts): ImportExportAdapter {
  async function channels(): Promise<GrammarChannel[]> {
    // The languages a channel offers: its list, and its default language always (`toScopeChannel`).
    return (await ports.salesChannels.listAll()).map((c) => ({ id: c.id, code: c.code, languages: toScopeChannel(c).languages }));
  }

  function fixedCells(c: CatalogCategoryRecord, slugById: ReadonlyMap<string, string>): string[] {
    return [
      c.id,
      c.slug,
      c.parentCategoryId ? (slugById.get(c.parentCategoryId) ?? '') : '',
      String(c.sortOrder),
      c.name['en-US'] ?? '',
      c.isActive ? 'true' : 'false',
    ];
  }

  // By slug, as the export has always been. The port orders by sort order
  // then slug, because that is what its other eight callers want.
  const bySlug = (a: CatalogCategoryRecord, b: CatalogCategoryRecord) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

  return {
    name: 'categories',
    owners: ['catalog'],
    exportPermission: 'catalog:read',
    importPermission: 'catalog:write',
    // The fixed part; the export adds the URL-key columns (`exportTable`). `id` is first and is
    // always written (ruling OQ-3).
    exportHeader: FIXED_EXPORT_HEADER,

    async exportTable() {
      const [rows, allChannels, keys] = await Promise.all([
        ports.catalogCategories.listAll(),
        channels(),
        ports.catalogBulkImport.exportCategoryUrlKeys(),
      ]);
      const slugById = new Map(rows.map((c) => [c.id, c.slug]));
      const keyColumns = keyColumnsOf(allChannels);
      const own = new Map<string, string>();
      for (const row of keys) {
        const column = keyColumns.find(
          (c) => c.channelId === row.channelId && (c.languageCode ?? '').toLowerCase() === (row.languageCode ?? '').toLowerCase(),
        );
        // A key of a language the channel no longer offers has no column.
        if (column !== undefined) own.set(`${row.categoryId} ${column.header}`, row.key);
      }
      return {
        header: [...FIXED_EXPORT_HEADER, ...keyColumns.map((c) => c.header)],
        rows: [...rows]
          .sort(bySlug)
          .map((c) => [
            ...fixedCells(c, slugById),
            // Empty where the category inherits: an empty cell changes nothing on import.
            ...keyColumns.map((column) => {
              const key = own.get(`${c.id} ${column.header}`);
              return key === undefined ? '' : encodeCsvScopedCell({ kind: 'text', text: key });
            }),
          ]),
      };
    },

    async exportRows(): Promise<string[][]> {
      const rows = await ports.catalogCategories.listAll();
      const slugById = new Map(rows.map((c) => [c.id, c.slug]));
      return [...rows].sort(bySlug).map((c) => fixedCells(c, slugById));
    },

    // `is_active` is deliberately NOT listed here: `importHeader` is the set of
    // columns the CSV must carry, and requiring it would reject every
    // spreadsheet produced before this feature.
    importHeader: ['slug', 'parent_slug', 'sort_order', 'name_en'] as const,
    importHeaderAliases: { slug: [URL_KEY_ALIAS] },

    async importRows(records, options): Promise<BulkImportReport> {
      const header = (options?.header ?? Object.keys(records[0] ?? {})).map((name) => name.trim());
      // Channels are read only for a file that names one.
      const needsChannels = header.some((name) => name.startsWith('urlKey@'));
      const keyColumns = parseKeyColumns(header, needsChannels ? await channels() : []);
      const slugColumn = header.includes('slug') ? 'slug' : URL_KEY_ALIAS;

      const errors: BulkImportRowError[] = [];
      const rows: CategoryImportRow[] = [];

      for (const [index, record] of records.entries()) {
        // The export prefixes a cell a spreadsheet would read as a formula; the import drops it.
        const cell = (column: string): string | undefined => {
          const raw = record[column]?.trim();
          return raw === undefined ? undefined : readCsvCell(raw);
        };
        const slug = cell(slugColumn);
        if (!slug) {
          errors.push({ index, reason: `${slugColumn} is required` });
          continue;
        }

        const nameEn = cell('name_en');
        if (!nameEn) {
          errors.push({ index, reason: 'name_en is required' });
          continue;
        }

        const sortOrderRaw = record['sort_order']?.trim();
        const sortOrder = sortOrderRaw ? Number.parseInt(sortOrderRaw, 10) : 0;
        if (Number.isNaN(sortOrder)) {
          errors.push({ index, reason: `invalid sort_order: ${sortOrderRaw}` });
          continue;
        }

        const isActiveRaw = record['is_active']?.trim().toLowerCase();
        let isActive: boolean | undefined;
        if (isActiveRaw !== undefined && isActiveRaw !== '') {
          if (isActiveRaw === 'true' || isActiveRaw === '1') isActive = true;
          else if (isActiveRaw === 'false' || isActiveRaw === '0') isActive = false;
          else {
            errors.push({ index, reason: `invalid is_active: ${record['is_active']}` });
            continue;
          }
        }

        const urlKeys: CategoryImportUrlKey[] = [];
        let keyError: string | null = null;
        for (const column of keyColumns) {
          const read = readKeyCell(column, record[column.header] ?? '');
          if (read.kind === 'error') {
            keyError = read.reason;
            break;
          }
          if (read.kind === 'write') urlKeys.push(read.write);
        }
        if (keyError !== null) {
          errors.push({ index, reason: `${ERROR_CODES.VALIDATION_FAILED}: ${keyError}`, code: ERROR_CODES.VALIDATION_FAILED });
          continue;
        }

        const id = cell('id');
        rows.push({
          ...(id ? { id } : {}),
          slug,
          // Both columns are required headers, so every row states them: an
          // empty `parent_slug` means root rather than "leave the parent alone".
          parentSlug: cell('parent_slug') || null,
          sortOrder,
          name: { 'en-US': nameEn },
          ...(isActive !== undefined ? { isActive } : {}),
          ...(urlKeys.length > 0 ? { urlKeys } : {}),
        });
      }

      // A malformed cell stops the run before the owner is asked to do anything:
      // the promise is that either every row lands or none does, and half of the
      // validation living on each side must not weaken it.
      if (errors.length > 0) return { imported: 0, errors };
      const report = await ports.catalogBulkImport.importCategories(rows);
      // `catalog` names the Global key's column `slug`; a file that spells it `urlKey` reads its own,
      // in its refused cells and in its warnings (a key written at a URL redirects rule's source).
      if (slugColumn === 'slug' || (report.fieldErrors === undefined && report.warnings === undefined)) return report;
      return {
        ...report,
        ...(report.fieldErrors !== undefined
          ? { fieldErrors: report.fieldErrors.map((e) => (e.column === 'slug' ? { ...e, column: slugColumn } : e)) }
          : {}),
        ...(report.warnings !== undefined
          ? { warnings: report.warnings.map((w) => (w.column === 'slug' ? { ...w, column: slugColumn } : w)) }
          : {}),
      };
    },
  };
}
