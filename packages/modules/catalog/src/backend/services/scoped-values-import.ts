import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  PRODUCT_SCOPED_WRITE_CELLS_MAX,
  SEO_PRODUCT_FILE_COLUMNS,
  integrationWritableField,
  isUuidShape,
  scopedValueChangesSchema,
  toScopeChannel,
  type CatalogAttributeView,
  type FieldPath,
  type ProductImportCell,
  type ProductScopedValuesHookData,
  type ProductScopedValuesHookScope,
  type ProductScopedWriteCell,
  type ProductScopedWriteRefusalCode,
  type ProductScopedWriteResult,
  type ProductVisibility,
  type ScopeChannel,
  type ScopeRef,
  type ScopedValueChanges,
  type ScopedWriteOp,
  type SeoCellCheckAnswer,
  type SeoFileColumn,
  type SeoProductMetaField,
  type SeoProductMetaOwnValue,
  type SeoProductMetaWritePort,
  type UrlKeyWriteOutcome,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel, type SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';

import { productOutbox, scopedValuesHookScope } from '../commands/product-hook-data.js';
import {
  auditStates,
  opValue,
  ownValues,
  planScopedSave,
  withoutUnchangedCells,
  writeScopedSave,
  type ScopedSavePlan,
} from './scoped-values-save.service.js';
import { bumpScopeVersion, loadScopedState, pendingScopeOptions, resolveRequestScope, type ScopedProductState } from './scoped-values-state.js';
import type { UrlKeyService, UrlKeyWrite } from './url-key.service.js';
import { withProductStatusHookData } from '../commands/product-status-hook-data.js';
import type { GovernedChannelsSource } from './governed-pending.js';
import { addSeoAudit, seoChangedFields, writesStoredSeoValue, type SeoOwnValues } from './product-seo-cells.js';

/**
 * Feature 174, US4 (T083, T084; `contracts/pim-locale-mapping.md` §4, R13a, R21) — the integration
 * write of scoped values: a PIM connector through `catalogProductCommandPort.applyScopedValues`, a products
 * import through `catalogBulkImportPort`. One Command `product.scoped_values.import` per product.
 *
 * Every cell goes through the **save's** planner (`planScopedSave`), one cell at a time, so an
 * integration takes exactly the editor's refusals — the field's own value schema
 * (`scopedValueChangesSchema`: lengths, types), `FIELD_NOT_AT_SCOPE`, `validateScopedWrite`
 * (`required_empty`, `not_emptyable`, `inherit_at_global`) and the subject binding — but each
 * refusal is reported for its cell and the rest applied (per-cell tolerant, unlike the save).
 * The accepted cells are then planned per scope and written by the save's writers. On top: the
 * integration allowlist (`integrationWritableField`, else `not_supported`), no completeness gate
 * (A-6), URL keys in the URL-key service's `integration` mode (a held key is reported, a redirect
 * never taken over, FR-093).
 */

export interface ScopedImportDeps {
  membership: Pick<SalesChannelMembershipPort, 'listChannelsForEntity'>;
  listAttributes: () => Promise<CatalogAttributeView[]>;
  /**
   * Spec 202 T070 (FR-093) — the governed channels, presence-probed by the wiring; absent = none
   * (a non-member channel is `SCOPE_INVALID`, as before).
   */
  governedChannels?: GovernedChannelsSource;
  urlKeys: () => Pick<UrlKeyService, 'lockAndCheck'>;
  /**
   * Spec 216 (FR-005, FR-061; `contracts/products-csv-seo.md` §2a, §5) — `seo`'s write port for the
   * products import's SEO cells, behind the presence probe that decides whether it is asked at all.
   * `catalog` declares `seoProductMetaWritePort` `refuses-without`: absent (`isPresent()` false) the
   * SEO cells are refused `not_supported` and the row's other cells apply. Absent from the deps (the
   * connector's composition) = no SEO cell is ever written.
   */
  seo?: { isPresent(): boolean; port(): ScopedImportSeoPort };
}

/** What the import asks of `seoProductMetaWritePort`: the check before the write, and the write on the Command's `em`. */
export type ScopedImportSeoPort = Pick<SeoProductMetaWritePort<EntityManager>, 'checkCells' | 'readWithin' | 'applyWithin'>;

/** The check step's answers for one product's cells, by the cell's index in the row (spec 216, T112). */
export type SeoImportAnswers = ReadonlyMap<number, SeoCellCheckAnswer>;

/**
 * Spec 216 — what lets the import planner accept SEO cells (the run's `writeSeo`, with `seo` present
 * when the cells were checked): the check step's answers, as data, and the products file's column
 * table (injectable; default `SEO_PRODUCT_FILE_COLUMNS`). Absent, every SEO cell is `not_supported`.
 */
export interface SeoImportInput {
  answers: SeoImportAnswers;
  columns?: readonly SeoFileColumn[];
}

/** The SEO cells the planner accepted at one scope: the op to write per field, and each field's cell index. */
export interface PlannedSeoScope {
  scope: ScopeRef;
  changes: Record<string, ScopedWriteOp<string>>;
  indexes: Record<string, number>;
}

/** The SEO writes left at a scope once those equal to what it holds are dropped, with what it held. */
export interface SeoScopeWrite {
  scope: ScopeRef;
  changes: Record<string, ScopedWriteOp<string>>;
  before: Record<string, SeoProductMetaOwnValue>;
}

/**
 * The column table's `field` of a products-file SEO family (`seo:title` → `title`), or `null` when the
 * path is not `seo:<x>` or the table holds no such column.
 */
export function seoColumnField(path: string, columns: readonly SeoFileColumn[] = SEO_PRODUCT_FILE_COLUMNS): string | null {
  if (!path.startsWith('seo:')) return null;
  return columns.find((column) => column.column === path)?.field ?? null;
}

/**
 * Spec 216 (FR-006) — the writes of a planned SEO scope that change something, given what the scope
 * holds (`readWithin`); `null` when none does. Pure: the run and the dry run both use it.
 */
export function seoWritesOf(planned: PlannedSeoScope, stored: SeoOwnValues): SeoScopeWrite | null {
  const changes: Record<string, ScopedWriteOp<string>> = {};
  const before: Record<string, SeoProductMetaOwnValue> = {};
  for (const [field, op] of Object.entries(planned.changes)) {
    const own = stored[field];
    if (writesStoredSeoValue(op, own)) continue;
    changes[field] = op;
    before[field] = own ?? { inherited: true };
  }
  return Object.keys(changes).length === 0 ? null : { scope: planned.scope, changes, before };
}

/** What one product's integration write applies beside its cells (the products file's Global columns). */
export interface ScopedImportExtras {
  /** The products file's `visibility` column: the Global audience's visibility, its organisation list kept. */
  visibility?: ProductVisibility;
}

export type ScopedImportResult = ProductScopedWriteResult & {
  changedFields: string[];
  /**
   * Spec 216 — the SEO cells the check step refused, with its code as text (`too_long`, …). Internal:
   * never part of `ProductScopedWriteResult.refused`, whose codes are a closed set, and never answered
   * by `catalogProductCommandPort` (the connector writes no SEO cell).
   */
  seoRefused?: Array<{ index: number; code: string }>;
};

const scopeKey = (scope: ScopeRef): string =>
  scope.level === 'global'
    ? 'G'
    : scope.level === 'channel'
      ? `C:${scope.channelId}`
      : `CL:${scope.channelId}/${scope.languageCode.toLowerCase()}`;

/**
 * The call-level checks of every integration write that do not concern its caller: at most
 * {@link PRODUCT_SCOPED_WRITE_CELLS_MAX} cells, each a valid write op, no (field, scope) twice.
 * `catalogProductCommandPort.applyScopedValues` runs these (its `source` is the aggregate ports'
 * code, `specs/186-aggregate-ports/` research R-19.3; the registered-module rule went with the
 * removed `catalogProductScopeWritePort` in 0.114.0).
 */
export function assertIntegrationCells(cells: readonly ProductScopedWriteCell[]): void {
  if (cells.length > PRODUCT_SCOPED_WRITE_CELLS_MAX) {
    throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `At most ${PRODUCT_SCOPED_WRITE_CELLS_MAX} cells per call.`, {
      field: 'cells',
    });
  }
  // C2/C3 security review warn 2 — the op's shape, at runtime: an untyped caller's malformed op
  // is refused here and never read as an inherit (which would delete an override).
  const malformed = cells.findIndex((cell) => !isWriteOp(cell.op));
  if (malformed !== -1) {
    throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A cell carries no valid write operation.', {
      field: 'cells',
      index: malformed,
    });
  }
  const duplicate = firstDuplicateCell(cells);
  if (duplicate !== null) {
    throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'The same (field, scope) cell appears twice.', {
      field: 'cells',
      index: duplicate,
    });
  }
}

/** Exactly `{ op: 'set', value }`, `{ op: 'empty' }` or `{ op: 'inherit' }` — no other keys. */
function isWriteOp(op: unknown): op is ScopedWriteOp<unknown> {
  if (typeof op !== 'object' || op === null || Array.isArray(op)) return false;
  const keys = Object.keys(op).sort().join(',');
  const kind = (op as { op?: unknown }).op;
  if (kind === 'set') return keys === 'op,value' && (op as { value?: unknown }).value !== undefined;
  return (kind === 'empty' || kind === 'inherit') && keys === 'op';
}

/** The index of the first cell whose (field, scope) an earlier cell already named, else `null`. */
export function firstDuplicateCell(cells: readonly ProductImportCell[]): number | null {
  const seen = new Set<string>();
  for (const [index, cell] of cells.entries()) {
    const key = `${cell.field}@${scopeKey(cell.scope)}`;
    if (seen.has(key)) return index;
    seen.add(key);
  }
  return null;
}

const raw = (op: ScopedWriteOp<unknown>): unknown => {
  if (op.op === 'set') return op.value;
  if (op.op === 'empty') return null;
  if (op.op === 'inherit') return { inherit: true };
  // Fail closed: an op that is none of the three never becomes an inherit.
  throw new Error(`scoped import: not a write operation: ${String((op as { op?: unknown }).op)}`);
};

/** One allowlisted cell as the save's `changes` body, or `null` when the path names no such field. */
export function cellChanges(field: string, op: ScopedWriteOp<unknown>): Record<string, unknown> | null {
  const value = raw(op);
  if (
    field === 'name' ||
    field === 'description' ||
    field === 'status' ||
    field === 'window' ||
    field === 'urlKey' ||
    field === 'minOrderQuantity' ||
    field === 'returnable'
  ) {
    return { [field]: value };
  }
  const attribute = /^attribute:([a-z0-9_]{1,64})$/.exec(field);
  if (attribute) return { attributes: { [attribute[1]!]: value } };
  const gallery = /^gallery:([0-9a-f-]{36}):altText$/.exec(field);
  if (gallery) return { gallery: { items: { [gallery[1]!]: { altText: value } } } };
  const attachment = /^attachment:([0-9a-f-]{36}):(name|description)$/.exec(field);
  if (attachment) return { attachments: { [attachment[1]!]: { [attachment[2]!]: value } } };
  const unit = /^packagingUnit:([0-9a-f-]{36}):name$/.exec(field);
  if (unit) return { packagingUnits: { [unit[1]!]: { name: value } } };
  return null;
}

/** Whether a cell is a gallery item's, an attachment's or a packaging unit's; a file of thousands of rows names none. */
const namesSubjects = (cells: readonly ProductImportCell[]): boolean => cells.some((cell) => /^(gallery|attachment|packagingUnit):/.test(cell.field));

/** Deep-merges one cell's `changes` into a scope's body (the paths never collide: duplicates are refused first). */
function mergeChanges(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(source)) {
    const existing = target[key];
    const isObject = (v: unknown): v is Record<string, unknown> =>
      typeof v === 'object' && v !== null && !Array.isArray(v) && !Object.hasOwn(v, 'inherit');
    if (isObject(existing) && isObject(value) && !['window', 'audience'].includes(key)) mergeChanges(existing, value);
    else target[key] = value;
  }
}

/** A refusal of the save's planner, as the cell's code. */
function refusalOf(error: unknown): ProductScopedWriteRefusalCode {
  if (error instanceof HttpError) {
    if (error.code === ERROR_CODES.FIELD_NOT_AT_SCOPE) return 'FIELD_NOT_AT_SCOPE';
    if (error.code === ERROR_CODES.SCOPE_INVALID) return 'SCOPE_INVALID';
    if (error.code === ERROR_CODES.GLOBAL_ONLY_FIELD) return 'not_supported';
    if (error.code === ERROR_CODES.SCOPED_VALUE_INVALID) {
      const reason = (error.details as { fields?: Array<{ reason?: string }> } | undefined)?.fields?.[0]?.reason;
      if (
        reason === 'required_empty' ||
        reason === 'not_emptyable' ||
        reason === 'inherit_at_global' ||
        reason === 'subject_not_found' ||
        reason === 'not_supported'
      ) {
        return reason;
      }
      return 'invalid';
    }
    if (error.code === ERROR_CODES.VALIDATION_FAILED) return 'invalid';
  }
  throw error;
}

export interface PlannedIntegration {
  /** One plan per scope with accepted cells, in the order the scopes first appear. */
  plans: ScopedSavePlan[];
  /** The `urlKey` cells among the accepted ones, in input order, with their scope. */
  urlKeyCells: Array<{ index: number; scope: ScopeRef; op: ScopedWriteOp<unknown> }>;
  refused: ProductScopedWriteResult['refused'];
  /** Accepted cells that are not URL keys. */
  accepted: number;
  /** Spec 216 — the accepted SEO cells per scope, in the order the scopes first appear. */
  seo: PlannedSeoScope[];
  /** Spec 216 — the SEO cells the check step refused, with its code. */
  seoRefused: Array<{ index: number; code: string }>;
}

/**
 * Pure over the product's state: each cell checked alone (allowlist, scope, the save's planner),
 * the accepted ones planned per scope. `trustedChanges` (the products file's Global columns)
 * are added to the Global plan without the allowlist.
 *
 * Spec 216 (T020, T021) — `seo` lets the import path accept `seo:<field>` cells, for the families of
 * the column table only. The planner judges no SEO value: the check step before it did, and its answer
 * for the cell (by index) is taken as data — a refusal goes to `seoRefused` with its code, an
 * acceptance is collected per scope with the op the check normalised. Scope membership stays the
 * planner's (`SCOPE_INVALID`). SEO cells bypass `scopedValueChangesSchema` and the save's planner:
 * they are `seo`'s values, written through its port.
 */
export function planIntegrationCells(
  state: ScopedProductState,
  cells: readonly ProductImportCell[],
  trustedGlobal?: ScopedValueChanges,
  /**
   * `connector` — the PIM port's allowlist (R13a); `import` — the products file, which also writes
   * `minOrderQuantity` and `returnable` (coordinator decision, S1 block 2: the CSV grammar covers
   * every scoped product value; the connector exclusions apply to the PIM port only).
   */
  path: 'connector' | 'import' = 'connector',
  seo?: SeoImportInput,
): PlannedIntegration {
  const refused: ProductScopedWriteResult['refused'] = [];
  const seoRefused: PlannedIntegration['seoRefused'] = [];
  const seoByScope = new Map<string, PlannedSeoScope>();
  const byScope = new Map<string, { scope: ScopeRef; changes: Record<string, unknown> }>();
  const urlKeyCells: PlannedIntegration['urlKeyCells'] = [];
  let accepted = 0;
  const bodyAt = (scope: ScopeRef) => {
    const key = scopeKey(scope);
    let entry = byScope.get(key);
    if (!entry) {
      entry = { scope, changes: {} };
      byScope.set(key, entry);
    }
    return entry;
  };
  if (trustedGlobal && Object.keys(trustedGlobal).length > 0) mergeChanges(bodyAt({ level: 'global' }).changes, trustedGlobal);

  for (const [index, cell] of cells.entries()) {
    // An SEO family outside FieldPath (a later column) is refused before anything reads it as one.
    const refuse = (code: ProductScopedWriteRefusalCode) => refused.push({ index, scope: cell.scope, field: cell.field as FieldPath, code });
    if (cell.field.startsWith('seo:')) {
      const field = path === 'import' && seo !== undefined ? seoColumnField(cell.field, seo.columns) : null;
      const answer = field === null ? undefined : seo!.answers.get(index);
      if (field === null || answer === undefined) {
        refuse('not_supported');
        continue;
      }
      let scope: ScopeRef;
      try {
        scope = resolveCellScope(state, cell);
      } catch (error) {
        refuse(refusalOf(error));
        continue;
      }
      if (!answer.ok) {
        seoRefused.push({ index, code: answer.code });
        continue;
      }
      const key = scopeKey(scope);
      let entry = seoByScope.get(key);
      if (!entry) seoByScope.set(key, (entry = { scope, changes: {}, indexes: {} }));
      entry.changes[field] = answer.op;
      entry.indexes[field] = index;
      accepted += 1;
      continue;
    }
    const writable =
      integrationWritableField(cell.field) || (path === 'import' && (cell.field === 'minOrderQuantity' || cell.field === 'returnable'));
    const changes = writable ? cellChanges(cell.field, cell.op) : null;
    if (changes === null) {
      refuse('not_supported');
      continue;
    }
    let scope: ScopeRef;
    try {
      scope = resolveCellScope(state, cell);
    } catch (error) {
      refuse(refusalOf(error));
      continue;
    }
    const parsed = scopedValueChangesSchema.safeParse(changes);
    if (!parsed.success) {
      refuse('invalid');
      continue;
    }
    try {
      // `""` is "no change" in the write encoding: such a cell plans nothing and counts nowhere.
      if (planScopedSave(state, scope, parsed.data).cells.length === 0) continue;
      // A stored `''` Global description is "no description" (S2 block 2 review): re-importing
      // `NULL` there writes nothing.
      if (cell.field === 'description' && scope.level === 'global' && cell.op.op === 'empty' && (state.product.description ?? '') === '') {
        continue;
      }
    } catch (error) {
      refuse(refusalOf(error));
      continue;
    }
    if (cell.field === 'urlKey') {
      urlKeyCells.push({ index, scope, op: cell.op });
      continue;
    }
    mergeChanges(bodyAt(scope).changes, parsed.data as Record<string, unknown>);
    accepted += 1;
  }
  const plans = [...byScope.values()]
    .map(({ scope, changes }) => planScopedSave(state, scope, scopedValueChangesSchema.parse(changes)))
    .filter((plan) => plan.cells.length > 0);
  return { plans, urlKeyCells, refused, accepted, seo: [...seoByScope.values()], seoRefused };
}

/**
 * Issue #4033 — the existing channels the product is not on that `cells` name a URL key of. The
 * URL-key service takes such a key (issue #3268): a channel refuses a product whose key is taken
 * there, so the product's own key has to be stored first.
 */
async function urlKeyChannelsOf(em: EntityManager, state: ScopedProductState, cells: readonly ProductImportCell[]): Promise<ScopeChannel[]> {
  const known = new Set([...state.members, ...state.pendingChannels].map((channel) => channel.id));
  const ids = cells.flatMap(({ field, scope }) =>
    field === 'urlKey' && scope.level !== 'global' && isUuidShape(scope.channelId) && !known.has(scope.channelId) ? [scope.channelId] : [],
  );
  if (ids.length === 0) return [];
  return (await em.find(SalesChannel, { id: { $in: [...new Set(ids)] } }, { disableIdentityMap: true })).map(toScopeChannel);
}

/**
 * A cell's scope resolved against the product's channels (membership, offered languages, as spelled
 * there); a URL key's against {@link ScopedProductState.urlKeyChannels} too.
 */
function resolveCellScope(state: ScopedProductState, { field, scope }: Pick<ProductImportCell, 'field' | 'scope'>): ScopeRef {
  return resolveRequestScope(
    field === 'urlKey' ? [...state.members, ...(state.urlKeyChannels ?? [])] : state.members,
    scope.level === 'global'
      ? {}
      : scope.level === 'channel'
        ? { channelId: scope.channelId }
        : { channelId: scope.channelId, languageCode: scope.languageCode },
    pendingScopeOptions(state),
  );
}

/** The Command of an integration write (`PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport`). */
const SCOPED_IMPORT_ACTION = 'product.scoped_values.import';

/** {@link PlannedIntegration} with its unchanged cells dropped, and the hook data it leads to. */
export interface PlannedImport extends PlannedIntegration {
  /**
   * The hook data's scopes, given what the URL-key service answered for {@link PlannedIntegration.urlKeyCells}
   * and the SEO writes left once those equal to what each scope holds were dropped ({@link seoWritesOf}).
   */
  hookScopes(urlKeyOutcomes: readonly UrlKeyWriteOutcome[], seoWrites?: readonly SeoScopeWrite[]): ProductScopedValuesHookScope[];
}

/**
 * `specs/193-admin-form-extensions/` D-300.95 — the one plan of an import, from the product's
 * loaded state: the cells planned ({@link planIntegrationCells}), each that writes what its scope
 * already holds dropped (FR-114, `withoutUnchangedCells`: such a cell is not a change, so a value
 * stored before a field rule existed is not refused on an unchanged re-import, D-300.11), and the
 * hook data built from what is left. {@link runScopedImport} writes it; {@link planScopedImport}
 * checks it, so the dry run and the run cannot hand the field-rule check different data.
 */
export function planImport(
  state: ScopedProductState,
  cells: readonly ProductImportCell[],
  extras: ScopedImportExtras | undefined,
  path: 'connector' | 'import',
  seo?: SeoImportInput,
): PlannedImport {
  const planned = planIntegrationCells(state, cells, trustedChangesOf(state, extras), path, seo);
  const plans = planned.plans.map((plan) => withoutUnchangedCells(state, plan)).filter((plan) => plan.cells.length > 0);
  return {
    ...planned,
    plans,
    hookScopes: (urlKeyOutcomes, seoWrites = []) => importHookScopes(plans, planned.urlKeyCells, urlKeyOutcomes, seoWrites),
  };
}

/**
 * Spec 216 (FR-005, FR-006, FR-013; `contracts/products-csv-seo.md` §5) — the SEO half of an import's
 * plan, on the Command's `em` (the run) or the read `em` (the dry run): with `seo` effectively present,
 * each planned scope's stored own values through `readWithin`, and the writes that change something
 * ({@link seoWritesOf}). With `seo` gone since the cells were checked, every planned SEO cell is
 * refused `not_supported` (added to `planned.refused`) and nothing of it is written; the row's other
 * cells apply.
 */
async function seoWritesWithin(
  em: EntityManager,
  deps: Pick<ScopedImportDeps, 'seo'>,
  productId: string,
  cells: readonly ProductImportCell[],
  planned: PlannedImport,
): Promise<{ writes: SeoScopeWrite[]; port?: ScopedImportSeoPort; withdrawn: number }> {
  if (planned.seo.length === 0) return { writes: [], withdrawn: 0 };
  if (!deps.seo?.isPresent()) {
    let withdrawn = 0;
    for (const entry of planned.seo) {
      for (const index of Object.values(entry.indexes)) {
        planned.refused.push({ index, scope: cells[index]!.scope, field: cells[index]!.field as FieldPath, code: 'not_supported' });
        withdrawn += 1;
      }
    }
    planned.refused.sort((a, b) => a.index - b.index);
    return { writes: [], withdrawn };
  }
  const port = deps.seo.port();
  const writes: SeoScopeWrite[] = [];
  for (const entry of planned.seo) {
    // The port's field type names `seo`'s columns; the table's fields are those columns.
    const fields = Object.keys(entry.changes) as SeoProductMetaField[];
    const write = seoWritesOf(entry, await port.readWithin(em, { productId, scope: entry.scope, fields }));
    if (write) writes.push(write);
  }
  return { writes, port, withdrawn: 0 };
}

/** Thrown inside the Command when nothing applies, so the version bump rolls back with it. */
class NothingApplied extends Error {
  constructor(readonly result: ScopedImportResult) {
    super('nothing applied');
  }
}

/**
 * The Command `product.scoped_values.import` for one product: the version bump first (R7, an
 * unconditional `+ 1` — an integration holds no version), then the plan, the save's writers per
 * scope, the URL keys in `integration` mode, and one audit entry (`source` and every written cell
 * keyed `field@scope`). A call where nothing applies writes, audits and bumps nothing.
 */
export async function runScopedImport(
  commandBus: { run<T>(command: Command<T>): Promise<T> },
  deps: ScopedImportDeps,
  productId: string,
  cells: readonly ProductImportCell[],
  options: {
    /**
     * The integration's code, in both states of the entry and as its `callerSource`; `null` for
     * an aggregate-port call that named none.
     */
    source: string | null;
    extras?: ScopedImportExtras;
    path?: 'connector' | 'import';
    /** The aggregate port caller's extension input (spec 176); the bus refuses a key no hook claims. */
    extensions?: Readonly<Record<string, unknown>>;
    /** Spec 216 — the products import's SEO answers (`writeSeo`, cells checked); absent = SEO cells refused. */
    seo?: SeoImportInput;
  },
): Promise<ScopedImportResult> {
  // `specs/193-admin-form-extensions/` FR-112 — one entry per scope the import wrote, for the hook data.
  let hookScopes: ProductScopedValuesHookScope[] = [];
  const command: Command<ScopedImportResult> = {
    action: SCOPED_IMPORT_ACTION,
    objectType: 'product',
    objectId: productId,
    ...(options.extensions !== undefined ? { extensions: options.extensions } : {}),
    // Issue #2672 — the entry's own `callerSource` as well. The states keep `source` beside the
    // cells, the shape this action has always recorded: a product has no field of that name.
    ...(options.source !== null ? { callerSource: options.source } : {}),
    run: async ({ em }) => {
      await bumpScopeVersion(em, productId);
      const state = await loadScopedState(em, productId, deps, { subjects: namesSubjects(cells) });
      const path = options.path ?? 'connector';
      if (path === 'connector') state.urlKeyChannels = await urlKeyChannelsOf(em, state, cells);
      const planned = planImport(state, cells, options.extras, path, options.seo);
      const audit: { before: Record<string, unknown>; after: Record<string, unknown> } = { before: {}, after: {} };
      for (const plan of planned.plans) {
        const states = auditStates(plan, ownValues(state, plan));
        Object.assign(audit.before, states.before['cells'] as object);
        Object.assign(audit.after, states.after['cells'] as object);
        await writeScopedSave(em, state, plan);
      }

      // Spec 216 — the SEO cells, on this `em`: a refusal of `seo`'s write rolls the row back with it.
      const seo = await seoWritesWithin(em, deps, productId, cells, planned);
      for (const write of seo.writes) {
        await seo.port!.applyWithin(em, { productId, scope: write.scope, changes: write.changes as Partial<Record<SeoProductMetaField, ScopedWriteOp<string>>> });
        addSeoAudit(audit, write.scope, write.before, write.changes);
      }
      const seoFields = seo.writes.flatMap((write) => Object.keys(write.changes));

      const urlKeys: UrlKeyWriteOutcome[] = [];
      let urlKeysWritten = 0;
      let urlKeyEffects: { before: unknown; after: unknown } | undefined;
      if (planned.urlKeyCells.length > 0) {
        const writes: UrlKeyWrite[] = planned.urlKeyCells.map((cell) => ({
          scope: cell.scope,
          op: cell.op.op === 'set' ? { op: 'set', key: String(cell.op.value) } : { op: 'inherit' },
        }));
        const effects = await deps.urlKeys().lockAndCheck(em, productId, writes, { mode: 'integration' });
        for (const write of writes) {
          const key = write.op.op === 'set' ? write.op.key.normalize('NFC').toLowerCase() : null;
          const issue = key === null ? undefined : effects.issues.find((candidate) => candidate.key === key);
          urlKeys.push(issue ? { written: false, issue } : { written: true });
          if (!issue && effects.changed) urlKeysWritten += 1;
        }
        if (effects.changed) urlKeyEffects = { before: effects.before, after: effects.after };
      }

      const changedFields = [
        ...new Set([
          ...planned.plans.flatMap((plan) => plan.changedFields),
          ...(urlKeysWritten > 0 ? ['urlKeys'] : []),
          // Spec 216 (OQ-7, ruled B on 2026-12-23) — `seo` and `seo:<field>` per SEO field written.
          ...seoChangedFields(seoFields),
        ]),
      ];
      hookScopes = planned.hookScopes(urlKeysWritten > 0 ? urlKeys : [], seo.writes);
      const result: ScopedImportResult = {
        applied: planned.accepted - seo.withdrawn + urlKeysWritten,
        refused: planned.refused,
        urlKeys,
        changedFields,
        ...(planned.seoRefused.length > 0 ? { seoRefused: planned.seoRefused } : {}),
      };
      // Nothing written (every cell refused, or each already what the scope holds): roll back.
      if (planned.plans.length === 0 && urlKeysWritten === 0 && seo.writes.length === 0) throw new NothingApplied(result);
      const refusedCount = planned.refused.length + planned.seoRefused.length;
      return {
        result,
        before: { source: options.source, cells: audit.before, ...(urlKeyEffects ? { urlKey: urlKeyEffects.before } : {}) },
        after: {
          source: options.source,
          cells: audit.after,
          changedFields,
          ...(refusedCount > 0 ? { refused: refusedCount } : {}),
          ...(urlKeyEffects ? { urlKey: urlKeyEffects.after } : {}),
        },
      };
    },
    event: ({ changedFields }) =>
      changedFields.length === 0
        ? undefined
        : {
            eventName: 'product.updated.v1',
            payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), productId, changedFields },
          },
    // FR-112 — `PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport`.
    hookData: (): ProductScopedValuesHookData => ({ productId, scopes: hookScopes }),
    outboxData: ({ changedFields }) => productOutbox(productId, changedFields),
  };
  try {
    // Spec 202 T049 — hookable (`CATALOG_HOOKABLE_ACTIONS.productScopedValuesImport`).
    return await commandBus.run(withProductStatusHookData(command, [productId]));
  } catch (error) {
    if (error instanceof NothingApplied) return error.result;
    throw error;
  }
}

/**
 * The scoped hook data of an import: each plan's scope, then each URL key the import
 * wrote at its scope (`urlKey`, the key as written or `{ inherit: true }`, under
 * `urlKeys`). A key the URL-key service refused is not written, so it is not there.
 */
function importHookScopes(
  plans: readonly ScopedSavePlan[],
  urlKeyCells: PlannedIntegration['urlKeyCells'],
  outcomes: readonly UrlKeyWriteOutcome[],
  seoWrites: readonly SeoScopeWrite[],
): ProductScopedValuesHookScope[] {
  const byScope = new Map<string, { scope: ScopeRef; after: Record<string, unknown>; changedFields: string[] }>();
  for (const plan of plans) {
    const entry = scopedValuesHookScope(plan);
    byScope.set(scopeKey(plan.scope), { scope: entry.scope, after: { ...entry.after }, changedFields: [...entry.changedFields] });
  }
  urlKeyCells.forEach((cell, index) => {
    if (!outcomes[index]?.written) return;
    const key = scopeKey(cell.scope);
    const entry = byScope.get(key) ?? { scope: cell.scope, after: {}, changedFields: [] };
    entry.after['urlKey'] = opValue(cell.op);
    if (!entry.changedFields.includes('urlKeys')) entry.changedFields.push('urlKeys');
    byScope.set(key, entry);
  });
  // Spec 216 (FR-005) — the SEO cells as the save's hook data carries them: `seo:<field>` in the
  // scope's `after`, `seo` and `seo:<field>` among its changed fields (OQ-7 B).
  for (const write of seoWrites) {
    const key = scopeKey(write.scope);
    const entry = byScope.get(key) ?? { scope: write.scope, after: {}, changedFields: [] };
    for (const [field, op] of Object.entries(write.changes)) entry.after[`seo:${field}`] = opValue(op as ScopedWriteOp<unknown>);
    for (const name of seoChangedFields(Object.keys(write.changes))) if (!entry.changedFields.includes(name)) entry.changedFields.push(name);
    byScope.set(key, entry);
  }
  return [...byScope.values()];
}

/**
 * The plan of an import without writing (the products import's dry run).
 *
 * `specs/193-admin-form-extensions/` D-300.95 (issue #2156) — the plan is {@link planImport}'s,
 * the one the Command builds, and the field-rule check the Command would run in `beforeCommit` is
 * asked of the Command Bus for the hook data the Command would hand it
 * (`CommandBus.checkFieldRules`, which writes nothing). A refusal throws the Command's own
 * `HttpError`, so the caller reports it exactly as it reports the real run's.
 *
 * Where the Command would apply nothing (no cell changes anything and no URL key is written) it
 * stops before `beforeCommit`, so the check is not asked. What the dry run does not know: other
 * modules' `beforeCommit` hooks and `admit` middleware, and whether a URL key is free (a taken key
 * is `URL_KEY_TAKEN` on the real run only).
 */
export async function planScopedImport(
  commandBus: Pick<CommandBus, 'checkFieldRules'>,
  em: EntityManager,
  deps: Pick<ScopedImportDeps, 'membership' | 'listAttributes' | 'governedChannels' | 'seo'>,
  productId: string,
  cells: readonly ProductImportCell[],
  extras?: ScopedImportExtras,
  /** Spec 216 — the same SEO answers the run is given; the same `readWithin` unchanged check, on this read `em`. */
  seo?: SeoImportInput,
): Promise<Omit<ScopedImportResult, 'changedFields'>> {
  const state = await loadScopedState(em, productId, deps, { subjects: namesSubjects(cells) });
  const planned = planImport(state, cells, extras, 'import', seo);
  const seoWrites = await seoWritesWithin(em, deps, productId, cells, planned);
  const urlKeyOutcomes = dryRunUrlKeyOutcomes(state, planned.urlKeyCells);
  if (planned.plans.length > 0 || urlKeyOutcomes.length > 0 || seoWrites.writes.length > 0) {
    const data: ProductScopedValuesHookData = { productId, scopes: planned.hookScopes(urlKeyOutcomes, seoWrites.writes) };
    await commandBus.checkFieldRules({ action: SCOPED_IMPORT_ACTION, objectType: 'product', objectId: productId, data });
  }
  return {
    applied: planned.accepted - seoWrites.withdrawn + planned.urlKeyCells.length,
    refused: planned.refused,
    // URL-key availability is the real run's to check: the dry run reports every key as written.
    urlKeys: planned.urlKeyCells.map(() => ({ written: true })),
    ...(planned.seoRefused.length > 0 ? { seoRefused: planned.seoRefused } : {}),
  };
}

/**
 * What the dry run takes the URL-key service to have written, for the hook data only. The service
 * answers `changed` for its whole call, and the Command hands the hook its keys only when something
 * changed: so every planned key when one of them differs from what its scope holds, and none when
 * each is already stored (FR-114). Availability is not checked.
 */
function dryRunUrlKeyOutcomes(state: ScopedProductState, urlKeyCells: PlannedIntegration['urlKeyCells']): UrlKeyWriteOutcome[] {
  const changes = urlKeyCells.some((cell) => {
    const plan = planScopedSave(state, cell.scope, scopedValueChangesSchema.parse(cellChanges('urlKey', cell.op)));
    return withoutUnchangedCells(state, plan).cells.length > 0;
  });
  // As the run passes them: none at all when nothing was written.
  return changes ? urlKeyCells.map(() => ({ written: true })) : [];
}

function trustedChangesOf(state: ScopedProductState, extras: ScopedImportExtras | undefined): ScopedValueChanges | undefined {
  if (extras?.visibility === undefined) return undefined;
  return scopedValueChangesSchema.parse({
    audience: { visibility: extras.visibility, allowedOrganizationIds: [...state.product.allowedOrganizationIds] },
  });
}
