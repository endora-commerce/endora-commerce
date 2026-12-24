import { randomUUID } from 'node:crypto';
import { LockMode, UniqueConstraintViolationException, type EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  SEO_META_CHANGED_EVENT,
  SEO_META_IMPORT_LIST_MAX,
  SEO_META_IMPORT_UNDO_DEPTH,
  SEO_PAGE_DIRECTIVES_CHANGED_EVENT,
  chunkSeoMetaChangedTargets,
  type SeoMetaChangedEvent,
  type SeoMetaImportOutcomes,
  type SeoMetaImportRevertResult,
  type SeoMetaImportUndoStatus,
  type SeoPageDirectivesChangedEvent,
} from '@endora-commerce/contracts';
import { applyUndo, type Command, type RevertHandlers, type RevertRecord, type UndoResult } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { SeoMetaImport } from '../entities/seo-meta-import.entity.js';
import { SeoMetaImportItem } from '../entities/seo-meta-import-item.entity.js';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import {
  applySeoMetaOverrideState,
  changedSeoMetaKeys,
  directiveAnnouncements,
  pagesNaming,
  seoMetaOverrideAuditState,
  seoMetaOverrideHoldsNothing,
  type SeoMetaOverrideAddress,
  type SeoMetaOverrideState,
} from './seo-meta-override.commands.js';

/**
 * Spec 216 (`specs/216-seo-metadata-import-export/` research R-9, R-16, R-17; Constitution XIII) —
 * the SEO metadata sheet's two Commands: `seo_meta_override.import` and its undo,
 * `seo_meta_override.import.revert`.
 *
 * An import is one Command and one audit entry whatever the size of the file. The entry holds the
 * import id and its counts; `seo_meta_import_items` holds each changed override's whole state before
 * and after. Every decision — unchanged, removed, conflict — is made over that whole state, so a
 * value the file has no column for is kept, restored and compared like any other.
 *
 * Both take {@link lockImports}, so two imports, or an import and an undo, run one after the other.
 * An editor's save is not held by it: the rows are read `for update`, and a save committed before
 * that read is the state the import starts from.
 */

/** How many overrides are read, written and recorded at a time. */
const BATCH = 1_000;

/** Where a category's or CMS page's override sits. */
export interface SeoMetaSheetAddress {
  readonly entityType: 'category' | 'cms_page';
  readonly entityId: string;
  /** As the override spells it, or is to spell it. */
  readonly locale: string;
}

/** One accepted row of the sheet: the values it sets, `null` = removed. A field it does not name is kept. */
export interface SeoMetaSheetWrite extends SeoMetaSheetAddress {
  readonly values: Readonly<Record<string, string | null>>;
}

/** One override an import or its undo changed. The states are `seoMetaOverrideAuditState`; `null` = no row. */
export interface SeoMetaRowChange {
  readonly overrideId: string;
  readonly address: SeoMetaOverrideAddress;
  readonly before: SeoMetaOverrideState | null;
  readonly after: SeoMetaOverrideState | null;
  /** `changedSeoMetaKeys(before, after)`, never empty. */
  readonly changedKeys: readonly string[];
}

/**
 * Called once per Command, inside its `run`, after every write, with every override it changed. It
 * emits on the event bus, which holds the events until the Command commits, so a rolled-back Command
 * announces nothing. Never called when nothing changed.
 */
export type SeoMetaRowChangeAnnouncer = (changes: readonly SeoMetaRowChange[], em: EntityManager) => Promise<void>;

/**
 * Issue #2688's signal for the pages an import or its undo changed: the event the SEO editor's save
 * emits, naming each page once, at most `SEO_META_CHANGED_MAX_TARGETS` pages per event.
 */
export function seoMetaPagesAnnouncer(emit: (eventName: string, payload: SeoMetaChangedEvent) => void): SeoMetaRowChangeAnnouncer {
  return async (changes) => {
    const targets = changes.flatMap(({ address: { entityType, entityId } }) => (entityType === 'product' ? [] : [{ entityType, entityId }]));
    for (const chunk of chunkSeoMetaChangedTargets(targets)) {
      emit(SEO_META_CHANGED_EVENT, { eventId: randomUUID(), occurredAt: new Date().toISOString(), targets: chunk });
    }
  };
}

/**
 * Spec 220 — the announcement of the pages whose robots directive or canonical page an import or its
 * undo changed, and of the pages whose stored canonical names one of them: what the SEO editor's
 * save announces for one page.
 */
export function seoPageDirectivesAnnouncer(emit: (eventName: string, payload: SeoPageDirectivesChangedEvent) => void): SeoMetaRowChangeAnnouncer {
  return async (changes, em) => {
    const pages = changes.filter(({ changedKeys }) => changedKeys.includes('robots') || changedKeys.includes('canonical')).map(({ address }) => address);
    if (pages.length === 0) return;
    for (const event of directiveAnnouncements([...pages, ...(await pagesNaming(em, pages))])) emit(SEO_PAGE_DIRECTIVES_CHANGED_EVENT, event);
  };
}

/** A page whatever the language. */
export const seoMetaPageKey = ({ entityType, entityId }: Omit<SeoMetaSheetAddress, 'locale'>): string => `${entityType}\n${entityId}`;

export function seoMetaSheetAddressKey(address: SeoMetaSheetAddress): string {
  return `${address.entityType}\n${address.entityId}\n${address.locale}`;
}

function overrideAddress({ entityType, entityId, locale }: SeoMetaSheetAddress): SeoMetaOverrideAddress {
  return { entityType, entityId, channelId: null, locale };
}

/** What writing `values` over `before` comes to. The dry run and the Command both decide with this. */
export function planSeoMetaWrite(
  before: SeoMetaOverrideState | null,
  write: SeoMetaSheetWrite,
): { readonly outcome: 'created' | 'updated' | 'removed' | 'unchanged'; readonly after: SeoMetaOverrideState | null } {
  const base = before ?? seoMetaOverrideAuditState(blankOverride(randomUUID(), write));
  const after = { ...base, ...write.values };
  if (changedSeoMetaKeys(base, after).length === 0) return { outcome: 'unchanged', after: before };
  if (before === null) return { outcome: 'created', after };
  if (seoMetaOverrideHoldsNothing(after)) return { outcome: 'removed', after: null };
  return { outcome: 'updated', after };
}

function blankOverride(id: string, address: SeoMetaSheetAddress): SeoMetaOverride {
  return Object.assign(new SeoMetaOverride(), {
    id,
    entityType: address.entityType,
    entityId: address.entityId,
    salesChannelId: null,
    locale: address.locale,
  });
}

async function lockImports(em: EntityManager): Promise<void> {
  await em.execute(`select pg_advisory_xact_lock(hashtextextended('seo:meta-imports', 0))`);
}

/** Every stored override of these addresses' pages, by address, locked for the write. */
async function lockedOverrides(em: EntityManager, addresses: readonly SeoMetaSheetAddress[]): Promise<Map<string, SeoMetaOverride>> {
  const out = new Map<string, SeoMetaOverride>();
  for (const entityType of ['category', 'cms_page'] as const) {
    const ids = [...new Set(addresses.filter((a) => a.entityType === entityType).map((a) => a.entityId))];
    if (ids.length === 0) continue;
    const rows = await em.find(
      SeoMetaOverride,
      { entityType, entityId: { $in: ids }, salesChannelId: null, locale: { $ne: null } },
      { lockMode: LockMode.PESSIMISTIC_WRITE, orderBy: { id: 'asc' } },
    );
    for (const row of rows) {
      out.set(seoMetaSheetAddressKey({ entityType, entityId: row.entityId, locale: row.locale! }), row);
    }
  }
  return out;
}

/** An override created at an address in the file between the read and the write is that save's. */
async function flushOverrides(em: EntityManager): Promise<void> {
  try {
    await em.flush();
  } catch (error) {
    if (error instanceof UniqueConstraintViolationException) throw createdMeanwhile();
    throw error;
  }
}

const createdMeanwhile = (): HttpError =>
  new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'An SEO override of one of these pages was created by someone else meanwhile. Try again.');

function inBatches<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += BATCH) out.push(items.slice(start, start + BATCH));
  return out;
}

export interface ImportSeoMetaOverridesInput {
  readonly importId: string;
  readonly fileName: string | null;
  /** Every accepted row, at most one per address: only the locked rows say which of them change something. */
  readonly writes: readonly SeoMetaSheetWrite[];
  readonly refused: number;
  readonly announcers: readonly SeoMetaRowChangeAnnouncer[];
}

export interface ImportSeoMetaOverridesResult {
  /** `null` when nothing changed: no import is recorded. */
  readonly importId: string | null;
  readonly outcomes: SeoMetaImportOutcomes;
}

export function makeImportSeoMetaOverridesCommand(input: ImportSeoMetaOverridesInput): Command<ImportSeoMetaOverridesResult> {
  return {
    action: 'seo_meta_override.import',
    objectType: 'seo_meta_import',
    objectId: input.importId,
    run: async ({ em, actor }) => {
      await lockImports(em);
      const outcomes = { created: 0, updated: 0, removed: 0, unchanged: 0, refused: input.refused };
      const changes: SeoMetaRowChange[] = [];
      for (const batch of inBatches(input.writes)) {
        const stored = await lockedOverrides(em, batch);
        const spellings = new Set([...stored.keys()].map((key) => key.toLowerCase()));
        for (const write of batch) {
          const row = stored.get(seoMetaSheetAddressKey(write)) ?? null;
          const before = row === null ? null : seoMetaOverrideAuditState(row);
          const { outcome, after } = planSeoMetaWrite(before, write);
          outcomes[outcome] += 1;
          if (outcome === 'unchanged') continue;
          // The row was settled on no override in any spelling of its language, so one that differs
          // in case only was saved since. A second one beside it would answer neither.
          if (outcome === 'created' && spellings.has(seoMetaSheetAddressKey(write).toLowerCase())) throw createdMeanwhile();
          const target = row ?? blankOverride(randomUUID(), write);
          if (after === null) em.remove(target);
          else {
            applySeoMetaOverrideState(target, after);
            em.persist(target);
          }
          changes.push({ overrideId: target.id, address: overrideAddress(write), before, after, changedKeys: changedSeoMetaKeys(before, after) });
        }
        await flushOverrides(em);
        em.clear();
      }
      if (changes.length === 0) return { result: { importId: null, outcomes }, skipAudit: true };

      em.persist(
        em.create(SeoMetaImport, {
          id: input.importId,
          // By code point, as the column and the request schema count: a UTF-16 cut can split a pair.
          fileName: input.fileName === null ? null : [...input.fileName].slice(0, 255).join(''),
          actorAdminUserId: actor.actorAdminUserId,
          counts: outcomes,
          createdAt: await databaseTime(em),
        }),
      );
      await em.flush();
      await recordItems(em, input.importId, changes);
      await purgeOldImports(em);
      for (const announce of input.announcers) await announce(changes, em);
      return { result: { importId: input.importId, outcomes }, before: null, after: { importId: input.importId, ...outcomes } };
    },
  };
}

async function recordItems(em: EntityManager, importId: string, changes: readonly SeoMetaRowChange[]): Promise<void> {
  let ordinal = 0;
  for (const batch of inBatches(changes)) {
    for (const change of batch) {
      em.persist(
        em.create(SeoMetaImportItem, {
          importId,
          ordinal: ordinal++,
          overrideId: change.overrideId,
          entityType: change.address.entityType as SeoMetaImportItem['entityType'],
          entityId: change.address.entityId,
          locale: change.address.locale!,
          before: change.before,
          after: change.after,
        }),
      );
    }
    await em.flush();
    em.clear();
  }
}

/**
 * The database's clock, so imports made on servers whose own clocks differ keep the order they ran in.
 * Read under {@link lockImports}: `now()` would be the start of the transaction, before the wait.
 */
async function databaseTime(em: EntityManager): Promise<Date> {
  const [row] = await em.execute<Array<{ now: Date | string }>>('select clock_timestamp() as now');
  return new Date(row!.now);
}

/** Only the most recent imports keep what an undo needs; the older ones stay as history. */
async function purgeOldImports(em: EntityManager): Promise<void> {
  const old = `select id from seo_meta_imports order by created_at desc, id desc offset ${SEO_META_IMPORT_UNDO_DEPTH}`;
  await em.execute(`delete from seo_meta_import_items where import_id in (${old})`);
  await em.execute(`update seo_meta_imports set revertible = false where revertible and id in (${old})`);
}

export interface RevertSeoMetaImportInput {
  readonly importId: string;
  readonly announcers: readonly SeoMetaRowChangeAnnouncer[];
  /** The import's pages that no longer exist, by {@link seoMetaPageKey}: their overrides stay, listed as `missing`. */
  readonly deletedPages?: ReadonlySet<string>;
}

/** The undo as its Command answers it: a conflict's page by id only, its key being another module's. */
export type SeoMetaImportRevertOutcome = Omit<SeoMetaImportRevertResult, 'conflicts'> & {
  conflicts: Array<Omit<SeoMetaImportRevertResult['conflicts'][number], 'key'>>;
};

/** An override as `applyUndo` compares it: its absence is a state too, never `null`. */
const undoState = (state: SeoMetaOverrideState | null): Record<string, unknown> => (state === null ? { exists: false } : { ...state, exists: true });

function sameUndoState(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return changedSeoMetaKeys(a, b).length === 0;
}

/**
 * Undoes one import. Each override goes back to its whole state before the import, unless it
 * changed since: that one is a conflict and stays as it is. It is read **by address**, so an
 * override the import removed and somebody created again is seen, and is a conflict, also when it
 * spells the language in another case; one the import created and somebody removed is already back in
 * its prior state.
 *
 * An undo that wrote anything, or met no conflict that can be resolved, is final: a deleted page
 * (`missing`) never comes back. One that wrote nothing and met an override changed since leaves the
 * import open, so it can be undone again once that conflict is resolved.
 */
export function makeRevertSeoMetaImportCommand(input: RevertSeoMetaImportInput): Command<SeoMetaImportRevertOutcome> {
  const { importId } = input;
  return {
    action: 'seo_meta_override.import.revert',
    objectType: 'seo_meta_import',
    objectId: importId,
    run: async ({ em }) => {
      await lockImports(em);
      const record = await em.findOne(SeoMetaImport, { id: importId });
      if (record === null) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This import does not exist.', { importId });
      if (!record.revertible) {
        throw new HttpError(409, ERROR_CODES.SEO_META_IMPORT_NOT_REVERTIBLE, 'This import was already undone, or it is too old to undo.', { importId });
      }
      em.clear();

      let reverted = 0;
      let conflictCount = 0;
      let resolvable = false;
      const conflicts: SeoMetaImportRevertOutcome['conflicts'] = [];
      const changes: SeoMetaRowChange[] = [];
      for (let from = 0; ; from += BATCH) {
        const items = await em.find(SeoMetaImportItem, { importId, ordinal: { $gte: from, $lt: from + BATCH } }, { orderBy: { ordinal: 'asc' } });
        if (items.length === 0) break;
        const page = await undoItems(em, items, input.deletedPages ?? new Set());
        await flushOverrides(em);
        em.clear();
        reverted += page.reverted;
        conflictCount += page.conflicts.length;
        resolvable ||= page.conflicts.some((conflict) => conflict.reason !== 'missing');
        changes.push(...page.changes);
        const byId = new Map(items.map((item) => [item.overrideId, item]));
        for (const conflict of page.conflicts.slice(0, SEO_META_IMPORT_LIST_MAX - conflicts.length)) {
          const item = byId.get(conflict.recordId)!;
          conflicts.push({ entityType: item.entityType, entityId: item.entityId, language: item.locale, reason: conflict.reason });
        }
      }

      // `reverted` also counts overrides already in their state before the import, which wrote nothing.
      const undoStatus: SeoMetaImportUndoStatus = conflictCount === 0 ? 'reverted' : changes.length === 0 && resolvable ? 'none' : 'partially_reverted';
      if (undoStatus !== 'none') {
        await em.nativeUpdate(SeoMetaImport, { id: importId }, { undoStatus, revertible: false, revertedAt: await databaseTime(em) });
      }
      if (changes.length > 0) for (const announce of input.announcers) await announce(changes, em);
      const result = { reverted, conflictCount, conflicts, undoStatus };
      if (undoStatus === 'none') return { result, skipAudit: true };
      return {
        result,
        before: { importId, undoStatus: 'none' },
        after: { importId, undoStatus, reverted, conflicts: conflictCount },
      };
    },
  };
}

const addressOf = ({ entityType, entityId, locale }: SeoMetaSheetAddress): SeoMetaSheetAddress => ({ entityType, entityId, locale });

async function undoItems(
  em: EntityManager,
  items: readonly SeoMetaImportItem[],
  deletedPages: ReadonlySet<string>,
): Promise<{ reverted: number; conflicts: UndoResult['conflicts']; changes: SeoMetaRowChange[] }> {
  // The ORM reads an SQL null as `undefined` (`forceUndefined`).
  const itemOf = new Map(items.map((item) => [item.overrideId, { ...addressOf(item), before: item.before ?? null, after: item.after ?? null }]));
  const stored = await lockedOverrides(em, items);
  const spellings = new Set([...stored.keys()].map((key) => key.toLowerCase()));
  const rowOf = (rec: RevertRecord) => stored.get(seoMetaSheetAddressKey(itemOf.get(rec.recordId)!));
  const changes: SeoMetaRowChange[] = [];
  const handlers: RevertHandlers = {
    readCurrent: async (_em, rec) => {
      const row = rowOf(rec);
      const item = itemOf.get(rec.recordId)!;
      // No page can be restored once deleted, so its override serves nobody: nothing to undo there.
      if (deletedPages.has(seoMetaPageKey(item))) return null;
      // Restoring it beside one that spells its language in another case would leave the page two
      // overrides of one language. Equal to neither state of the item, so a conflict.
      if (row === undefined && item.before !== null && spellings.has(seoMetaSheetAddressKey(item).toLowerCase())) return { exists: 'in another spelling' };
      return undoState(row === undefined ? null : seoMetaOverrideAuditState(row));
    },
    equals: sameUndoState,
    restore: async (_em, rec) => {
      const item = itemOf.get(rec.recordId)!;
      const row = rowOf(rec);
      const current = row === undefined ? null : seoMetaOverrideAuditState(row);
      const target = row ?? blankOverride(rec.recordId, item);
      if (item.before === null) em.remove(target);
      else {
        applySeoMetaOverrideState(target, item.before);
        em.persist(target);
      }
      changes.push({
        overrideId: target.id,
        address: overrideAddress(item),
        before: current,
        after: item.before,
        changedKeys: changedSeoMetaKeys(current, item.before),
      });
    },
  };
  const records = [...itemOf].map(([recordId, item]) => ({ recordId, before: undoState(item.before), after: undoState(item.after) }));
  const outcome = await applyUndo(em, records, handlers);
  return { reverted: outcome.reverted.length, conflicts: outcome.conflicts, changes };
}
