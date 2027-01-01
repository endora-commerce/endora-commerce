import {
  PRODUCT_FIELD_SCOPE_SETS,
  SEO_PRODUCT_FILE_COLUMNS,
  attributeFieldSpec,
  type AttributeValueType,
  type FieldPath,
  type FieldScopeSpec,
  type ScopeLevel,
  type ScopeRef,
  type SeoColumnFamily,
  type SeoFileColumn,
} from '@endora-commerce/contracts';
import { ImportFileError, type ImportFileIssueDetail } from '../adapter.js';

/**
 * Feature 174 (`specs/174-product-editor-scope-switcher/contracts/import-profiles-and-csv.md`
 * §2.1, research R14) — the one anchored header grammar of the products file.
 *
 * | Column | Meaning |
 * | --- | --- |
 * | `sku` | the key |
 * | `id`, `slug`, `type` | export-only, ignored on import |
 * | `visibility` | Global only |
 * | `<field>` | the Global value |
 * | `<field>@<channel code>` | the Channel scope |
 * | `<field>@<channel code>/<language>` | the Channel × language scope (fields whose set has CL) |
 * | `<field>[<locale>]`, `<field>[<locale>\|<source channel>]` | a source-locale value, mapped by the profile |
 *
 * `<field>` is `name`, `description`, `urlKey`, `status`, `minOrderQuantity`, `returnable`,
 * `attribute:<key>`, or an SEO family of `SEO_PRODUCT_FILE_COLUMNS` (`seo:title`, …; spec 216, FR-001,
 * FR-060 — read from the table, so a row added there is a column here with no other change; any other
 * `seo:<x>` is not a column) (coordinator ruling 2026-11-03: the minimum order quantity, the returnable
 * flag and multiselect attributes travel at G and C; MOQ `NULL` = no minimum, multiselect
 * `NULL` = none selected). Every header
 * either matches exactly one rule or is a file error, and so is an unknown channel code, a
 * language the channel does not offer, an unknown attribute, a scope the field's set lacks, and
 * two headers naming the same column after normalisation (locale tags compare
 * case-insensitively with `_` = `-`; languages and channel codes case-insensitively).
 */

/** Channel and source-channel codes (R14). */
const CODE = '[A-Za-z0-9_.-]{1,100}';
const CATALOG_FIELDS = 'name|description|urlKey|status|minOrderQuantity|returnable|attribute:[a-z0-9_]{1,64}';
const LANGUAGE = '([A-Za-z]{2,3}(?:-[A-Za-z]{2})?)';
const LOCALE = '([A-Za-z]{2,3}(?:[_-][A-Za-z]{2})?)';

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The three header rules over the catalog fields and the SEO families of one column table. */
interface HeaderRules {
  readonly global: RegExp;
  readonly scope: RegExp;
  readonly locale: RegExp;
  readonly seo: ReadonlyMap<string, SeoFileColumn>;
}

const rulesByTable = new WeakMap<readonly SeoFileColumn[], HeaderRules>();

function headerRules(table: readonly SeoFileColumn[]): HeaderRules {
  const cached = rulesByTable.get(table);
  if (cached) return cached;
  const families = table.map((row) => escapeRegExp(row.column));
  const field = `(${[CATALOG_FIELDS, ...families].join('|')})`;
  const rules: HeaderRules = {
    global: new RegExp(`^${field}$`),
    scope: new RegExp(`^${field}@(${CODE})(?:/${LANGUAGE})?$`),
    locale: new RegExp(`^${field}\\[${LOCALE}(?:\\|(${CODE}))?\\]$`),
    seo: new Map(table.map((row) => [row.column, row])),
  };
  rulesByTable.set(table, rules);
  return rules;
}

/** The most columns and rows one products file carries (`import-profiles-and-csv.md` §2). */
export const PRODUCTS_CSV_COLUMNS_MAX = 500;
export const PRODUCTS_CSV_ROWS_MAX = 50_000;
/** The longest cell (a description, `scoped-values-api.md` R21 bounds). */
export const PRODUCTS_CSV_CELL_MAX = 20_000;
/**
 * The most row errors, and the most field errors, one report lists (C2/C3 security review): the
 * file caps alone allow 25 million refused cells. The rest are counted, never listed.
 */
export const PRODUCTS_REPORT_ERRORS_MAX = 1_000;

export interface GrammarChannel {
  id: string;
  code: string;
  languages: readonly string[];
}

export interface GrammarAttribute {
  key: string;
  valueType: AttributeValueType;
  scopable: boolean;
  isRequired: boolean;
}

export interface ProductsHeaderContext {
  channels: readonly GrammarChannel[];
  attributes: ReadonlyMap<string, GrammarAttribute>;
  /** Spec 216 — the SEO column table the header reads; `SEO_PRODUCT_FILE_COLUMNS` unless a test injects one. */
  seoColumns?: readonly SeoFileColumn[];
}

/** The most rows one `importProducts` call carries (spec 216, research R-15): the batch `catalog` checks SEO cells in. */
export const PRODUCTS_IMPORT_BATCH_ROWS = 1_000;

/**
 * How a column's cells read. A text column is read verbatim (never trimmed); a guarded column
 * takes the formula guard both ways (FR-118). Every text column is guarded, and so is an option
 * column (select, enum, multiselect): its values are text a PIM sync can create (C2/C3 security
 * review). Numbers, prices, booleans, dates and the status are neither.
 */
export interface FieldInfo {
  field: FieldPath | SeoColumnFamily;
  spec: FieldScopeSpec;
  text: boolean;
  guarded: boolean;
  valueType: AttributeValueType | 'text' | 'status';
  /** Spec 216 — the column table row of an SEO family; absent for every catalog field. */
  seo?: SeoFileColumn;
}

export type ProductsColumn =
  | { kind: 'key'; header: string }
  | { kind: 'ignored'; header: string }
  | { kind: 'visibility'; header: string }
  | { kind: 'scoped'; header: string; info: FieldInfo; scope: ScopeRef }
  | { kind: 'locale'; header: string; info: FieldInfo; locale: string; sourceChannel: string | null };

export type HeaderParse = { ok: true; columns: ProductsColumn[] } | { ok: false; errors: string[] };

const EXPORT_ONLY = new Set(['id', 'slug', 'type']);

/** The product fields whose cells are values, not text: no formula guard, typed on import. */
const VALUE_FIELDS: Readonly<Record<string, FieldInfo['valueType']>> = {
  status: 'status',
  minOrderQuantity: 'number',
  returnable: 'boolean',
};

/** Whether an attribute's cells take the formula guard: text and option values do. */
export function isGuardedAttributeType(valueType: AttributeValueType): boolean {
  return valueType === 'string' || valueType === 'select' || valueType === 'enum' || valueType === 'multiselect';
}

/** Every SEO family is text at every scope; `NULL` is the empty value exactly where the row says so. */
const SEO_LEVELS: readonly ScopeLevel[] = ['G', 'C', 'CL'];

function fieldInfo(field: string, ctx: ProductsHeaderContext, rules: HeaderRules): FieldInfo | string {
  const seo = rules.seo.get(field);
  if (seo !== undefined) {
    return {
      field: seo.column as SeoColumnFamily,
      spec: { levels: SEO_LEVELS, required: false, emptyable: seo.nullCell === 'empty_value' },
      text: true,
      guarded: true,
      valueType: 'text',
      seo,
    };
  }
  if (field.startsWith('attribute:')) {
    const key = field.slice('attribute:'.length);
    const def = ctx.attributes.get(key);
    if (def === undefined) return `unknown attribute "${key}"`;
    return {
      field: field as FieldPath,
      spec: attributeFieldSpec(def),
      text: def.valueType === 'string',
      guarded: isGuardedAttributeType(def.valueType),
      valueType: def.valueType,
    };
  }
  const spec = (PRODUCT_FIELD_SCOPE_SETS as Record<string, FieldScopeSpec>)[field]!;
  const valueType = VALUE_FIELDS[field];
  return {
    field: field as FieldPath,
    spec,
    text: valueType === undefined,
    guarded: valueType === undefined,
    valueType: valueType ?? 'text',
  };
}

/**
 * Feature 214 (`specs/214-category-url-keys/contracts/csv-format.md`) — the scope rule of this
 * grammar for one field, `<field>@<channel code>` or `<field>@<channel code>/<language>`, which the
 * categories file's `urlKey@…` columns share. Group 1 is the channel code, group 2 the language.
 */
export function scopeColumnPattern(field: string): RegExp {
  return new RegExp(`^${field}@(${CODE})(?:/${LANGUAGE})?$`);
}

/** The channels of a header context by lower-cased code: codes compare case-insensitively. */
export function channelsByCode(channels: readonly GrammarChannel[]): Map<string, GrammarChannel> {
  return new Map(channels.map((channel) => [channel.code.toLowerCase(), channel]));
}

/**
 * The channel a scope column names and its language in the channel's own spelling (`null` for the
 * Channel scope), or the file error naming the column: an unknown channel code, a language the
 * channel does not offer.
 */
export function resolveScopeColumn(
  name: string,
  code: string,
  language: string | undefined,
  byCode: ReadonlyMap<string, GrammarChannel>,
): { ok: true; channel: GrammarChannel; languageCode: string | null } | { ok: false; error: string } {
  const channel = byCode.get(code.toLowerCase());
  if (channel === undefined) return { ok: false, error: `${name}: unknown sales channel "${code}"` };
  if (language === undefined) return { ok: true, channel, languageCode: null };
  const spelled = channel.languages.find((l) => l.toLowerCase() === language.toLowerCase());
  if (spelled === undefined) return { ok: false, error: `${name}: the channel "${channel.code}" does not offer the language "${language}"` };
  return { ok: true, channel, languageCode: spelled };
}

/** The key two headers naming one (field, scope) share after normalisation. */
export function scopeColumnKey(field: string, channelId: string, languageCode: string | null): string {
  return `${field}@${channelId}${languageCode === null ? '' : `/${languageCode.toLowerCase()}`}`;
}

const levelOf = (scope: ScopeRef): ScopeLevel =>
  scope.level === 'global' ? 'G' : scope.level === 'channel' ? 'C' : 'CL';

const normalisedLocale = (tag: string): string => tag.toLowerCase().replace(/-/g, '_');

/** Parse the header row (§2.1). The order of the answer is the order of the header. */
export function parseProductsHeader(header: readonly string[], ctx: ProductsHeaderContext): HeaderParse {
  const errors: string[] = [];
  const columns: ProductsColumn[] = [];
  const seen = new Map<string, string>();
  const byCode = channelsByCode(ctx.channels);
  const rules = headerRules(ctx.seoColumns ?? SEO_PRODUCT_FILE_COLUMNS);

  if (header.length > PRODUCTS_CSV_COLUMNS_MAX) {
    return { ok: false, errors: [`The file has ${header.length} columns; at most ${PRODUCTS_CSV_COLUMNS_MAX} are accepted.`] };
  }

  for (const raw of header) {
    const name = raw.trim();
    let column: ProductsColumn | null = null;
    let key = '';
    if (name === 'sku') {
      column = { kind: 'key', header: name };
      key = 'sku';
    } else if (EXPORT_ONLY.has(name)) {
      column = { kind: 'ignored', header: name };
      key = name;
    } else if (name === 'visibility') {
      column = { kind: 'visibility', header: name };
      key = name;
    } else if (rules.global.test(name)) {
      const info = fieldInfo(name, ctx, rules);
      if (typeof info === 'string') {
        errors.push(`${name}: ${info}`);
        continue;
      }
      column = { kind: 'scoped', header: name, info, scope: { level: 'global' } };
      key = `${name}@G`;
    } else if (rules.scope.test(name)) {
      const [, field, code, language] = rules.scope.exec(name)!;
      const info = fieldInfo(field!, ctx, rules);
      if (typeof info === 'string') {
        errors.push(`${name}: ${info}`);
        continue;
      }
      const resolved = resolveScopeColumn(name, code!, language, byCode);
      if (!resolved.ok) {
        errors.push(resolved.error);
        continue;
      }
      const { channel, languageCode } = resolved;
      const scope: ScopeRef =
        languageCode === null
          ? { level: 'channel', channelId: channel.id }
          : { level: 'channel_language', channelId: channel.id, languageCode };
      if (!info.spec.levels.includes(levelOf(scope))) {
        errors.push(`${name}: "${field}" cannot be set at this scope (its levels are ${info.spec.levels.join(', ')})`);
        continue;
      }
      column = { kind: 'scoped', header: name, info, scope };
      key = scopeColumnKey(field!, channel.id, languageCode);
    } else if (rules.locale.test(name)) {
      const [, field, locale, sourceChannel] = rules.locale.exec(name)!;
      const info = fieldInfo(field!, ctx, rules);
      if (typeof info === 'string') {
        errors.push(`${name}: ${info}`);
        continue;
      }
      column = { kind: 'locale', header: name, info, locale: locale!, sourceChannel: sourceChannel ?? null };
      key = `${field}[${normalisedLocale(locale!)}|${(sourceChannel ?? '').toLowerCase()}]`;
    } else {
      errors.push(`${name === '' ? '(empty header)' : name.slice(0, 120)}: not a column of the products file`);
      continue;
    }
    const previous = seen.get(key);
    if (previous !== undefined) {
      errors.push(`${name}: names the same column as "${previous}"`);
      continue;
    }
    seen.set(key, name);
    columns.push(column);
  }
  if (!columns.some((column) => column.kind === 'key')) errors.push('Missing required header column: sku');
  return errors.length > 0 ? { ok: false, errors } : { ok: true, columns };
}

/** A products file refused as a whole (`import-profiles-and-csv.md` §2.1): no row is imported. */
export class ProductsFileError extends ImportFileError {
  constructor(fileErrors: readonly string[], issueDetails: ReadonlyArray<ImportFileIssueDetail | undefined> = []) {
    super('products', fileErrors, issueDetails);
    this.name = 'ProductsFileError';
  }
}
