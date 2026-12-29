import {
  aggregateCommandSourceSchema,
  ERROR_CODES,
  type AdminUserReadPort,
  type AdminUserRecord,
  type RecordHistoryPage,
  type RecordHistoryQuery,
  type RecordReference,
} from '@endora-commerce/contracts';
import { HttpError } from '../../http/error-envelope.js';
import type { AuditPort } from '../ports/audit.js';
import type { AuditLogEntry } from './audit-log-entry.entity.js';

/**
 * Reading a record's own history out of the audit log (issue #1031;
 * `specs/conventions/audit-state.md` §3): the part every record history has in
 * common, written once.
 *
 * The audit log is the history. An entry names what a write changed and points,
 * by `valueChangeId`, at the row of the owner's own store that holds the values;
 * the owner reads those rows by the id of a record it has already authorised,
 * and this module puts them in the place of the names.
 *
 * **What stays with the owner**: deciding who may read the record, before any
 * of this runs; the store and its query; and what an entry's states may show
 * this reader (`serve`).
 */

/** The most the audit port answers in one read (`AuditPort.query`), whatever is asked. */
const AUDIT_QUERY_CAP = 500;

/**
 * How far back a history reaches: one entry fewer than the cap, so a read that
 * comes back full proves an earlier entry exists and the last page says so
 * (`truncated`) instead of ending as if it were the whole of it.
 */
export const RECORD_HISTORY_REACH = AUDIT_QUERY_CAP - 1;

/** The audit keys that stand in for values the owner's store keeps. */
const VALUE_POINTER = 'valueChangeId';
const CHANGED_FIELDS = 'changedFields';
const CHANGED_CUSTOM_FIELDS = 'changedCustomFields';
const CUSTOM_FIELD_VALUES = 'customFieldValues';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One row of an owner's value store: the changed values of one write, either side. */
export interface RecordValueChange {
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly after: Readonly<Record<string, unknown>> | null;
  /**
   * The row holds a value for every name its entry carries, under whatever key
   * (`value` as an amount and a currency): no name is left beside the values.
   */
  readonly holdsEveryName?: boolean;
}

/** An entry's two states. */
export interface RecordHistoryStates {
  readonly before: unknown;
  readonly after: unknown;
}

function asRecord(state: unknown): Record<string, unknown> | null {
  return state === null || typeof state !== 'object' || Array.isArray(state) ? null : (state as Record<string, unknown>);
}

export function encodeRecordHistoryCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url');
}

/** The offset a cursor names; a cursor no history issued is a malformed request, never "page one". */
export function decodeRecordHistoryCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { o?: unknown } | null;
    if (typeof parsed?.o === 'number' && Number.isInteger(parsed.o) && parsed.o >= 0) return parsed.o;
  } catch {
    // Falls through to the refusal below.
  }
  throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'The cursor is not one this history issued.');
}

/** The store row an entry points at — on the state after, else on the state before — or `null`. */
export function valueChangeIdOf(states: RecordHistoryStates): string | null {
  for (const state of [states.after, states.before]) {
    const id = asRecord(state)?.[VALUE_POINTER];
    if (typeof id === 'string' && UUID.test(id)) return id;
  }
  return null;
}

/** The field and custom-field names a store row holds a value for, on either side. */
function storedNames(change: RecordValueChange): { fields: ReadonlySet<string>; customFields: ReadonlySet<string> } {
  const fields = new Set<string>();
  const customFields = new Set<string>();
  for (const side of [change.before, change.after]) {
    for (const key of Object.keys(side ?? {})) {
      if (key !== CUSTOM_FIELD_VALUES) fields.add(key);
    }
    for (const key of Object.keys(asRecord(side?.[CUSTOM_FIELD_VALUES]) ?? {})) customFields.add(key);
  }
  return { fields, customFields };
}

/** `names` without the ones in `stored`; `undefined` when none is left. */
function namesLeft(names: unknown, stored: ReadonlySet<string>): unknown {
  if (!Array.isArray(names)) return names;
  const left = names.filter((name) => typeof name !== 'string' || !stored.has(name));
  return left.length === 0 ? undefined : left;
}

/**
 * An entry with the values its owner's store kept for it. The pointer always
 * goes. A name the row holds a value for goes too, because the value stands in
 * its place; a name it does not — a field the owner keeps no values for, or
 * says only that it changed — stays, unless the row says it holds them all.
 * Without a row every name stays. An empty side adds nothing: something that
 * went keeps no state after.
 */
export function withStoredValues(states: RecordHistoryStates, change: RecordValueChange | null): RecordHistoryStates {
  const stored = change === null ? null : storedNames(change);
  const strip = (state: unknown): unknown => {
    const record = asRecord(state);
    if (record === null) return state;
    const out = { ...record };
    delete out[VALUE_POINTER];
    if (stored !== null) {
      for (const [key, names] of [
        [CHANGED_FIELDS, stored.fields],
        [CHANGED_CUSTOM_FIELDS, stored.customFields],
      ] as const) {
        if (!(key in out)) continue;
        const left = change?.holdsEveryName ? undefined : namesLeft(out[key], names);
        if (left === undefined) delete out[key];
        else out[key] = left;
      }
    }
    return out;
  };
  const merge = (state: unknown, values: RecordValueChange['before']): unknown => {
    const stripped = strip(state);
    if (values === null || (stripped === null && Object.keys(values).length === 0)) return stripped;
    return { ...(asRecord(stripped) ?? {}), ...values };
  };
  return { before: merge(states.before, change?.before ?? null), after: merge(states.after, change?.after ?? null) };
}

/**
 * An entry's state for a reader who may not read custom fields
 * (`custom_fields:read`): without their values and without the names of the
 * changed ones.
 */
export function withoutCustomFields(state: unknown): unknown {
  const record = asRecord(state);
  if (record === null) return state;
  const { [CUSTOM_FIELD_VALUES]: _values, [CHANGED_CUSTOM_FIELDS]: _names, ...rest } = record;
  return rest;
}

/**
 * The actions whose own state has a field called `source`: an Opportunity's creation (its origin)
 * and the steps of a merge (what started it). Their `source` is never read as a caller's code.
 */
const OWN_SOURCE_ACTION = /^crm\.opportunity\.create$|\.merge(?:[._]|$)/;

/**
 * Which caller asked for the write of an entry (issue #2720), and the state after without the code
 * where it was read from there. The code is the entry's `callerSource`; an entry recorded before
 * 0.116.0 carries it as `stateAfter.source` instead, beside the record's fields
 * (`specs/conventions/audit-state.md`), and there it is no field of the record.
 */
export function readCallerSource(entry: {
  readonly action: string;
  readonly callerSource?: string | null;
  readonly stateAfter?: unknown;
}): { readonly callerSource: string | null; readonly after: unknown } {
  const after = entry.stateAfter ?? null;
  const own = entry.callerSource?.trim();
  if (own) return { callerSource: own, after };
  const state = asRecord(after);
  if (state === null || OWN_SOURCE_ACTION.test(entry.action)) return { callerSource: null, after };
  const { source, ...rest } = state;
  const code = aggregateCommandSourceSchema.safeParse(source);
  return code.success ? { callerSource: code.data, after: rest } : { callerSource: null, after };
}

export interface RecordHistoryDeps {
  /** The kernel's audit port. */
  readonly auditLog: Pick<AuditPort, 'query'>;
  /** Names whoever acted; resolved per call. */
  readonly adminUsers: Pick<AdminUserReadPort, 'findByIds'>;
}

/** What an owner serves of one entry: its states as this reader may see them, and what their texts name. */
export interface ServedRecordHistoryEntry extends RecordHistoryStates {
  readonly references?: readonly RecordReference[];
}

export interface RecordHistoryInput {
  /** The object type and id the record's Commands are recorded under — of a record **already authorised**. */
  readonly objectType: string;
  readonly objectId: string;
  readonly query: RecordHistoryQuery;
  /**
   * Whether this reader is shown the entry at all; every entry when absent. An
   * entry left out does not count towards a page, so the whole reach is read.
   */
  readonly shows?: (entry: AuditLogEntry) => boolean;
  /** What the administrators who acted are called; by name, or by e-mail without one, when absent. */
  readonly nameAdmins?: (admins: readonly AdminUserRecord[]) => Promise<(admin: AdminUserRecord) => string>;
  /**
   * What an entry's own states may show, before the store's values take the place of the names; as
   * recorded when absent. A record whose older entries still hold values serves their names here:
   * past this point a value from the entry and one from the store look the same.
   */
  readonly recorded?: (entry: RecordHistoryStates) => RecordHistoryStates;
  /** The owner's store rows for the pointers of this page, **read by the record's own id**, by row id. */
  readonly valueChanges: (ids: readonly string[]) => Promise<ReadonlyMap<string, RecordValueChange>>;
  /** What this reader sees of the page's entries, in their order, one answer per entry. Never called for an empty page. */
  readonly serve: (entries: readonly RecordHistoryStates[]) => Promise<readonly ServedRecordHistoryEntry[]>;
}

/**
 * Who acted: an administrator by name; a customer acting for themselves in the
 * storefront, as such and never by name; otherwise the system.
 */
function actorOf(
  entry: { actorAdminUserId?: string | null; actorCustomerAccountId?: string | null },
  names: ReadonlyMap<string, string>,
): RecordHistoryPage['data'][number]['actor'] {
  const adminId = entry.actorAdminUserId ?? null;
  if (adminId !== null) return { kind: 'admin', id: adminId, name: names.get(adminId) ?? null };
  return { kind: entry.actorCustomerAccountId ? 'customer' : 'system', id: null, name: null };
}

/** One page of a record's history, newest first. */
export async function readRecordHistory(deps: RecordHistoryDeps, input: RecordHistoryInput): Promise<RecordHistoryPage> {
  const { query } = input;
  const offset = decodeRecordHistoryCursor(query.cursor);
  const { shows } = input;
  // One row more than the page tells whether there is another page; nothing is
  // asked beyond the port's own cap. Entries that may be left out are all read
  // first, so the shown ones are known before paging.
  const read = await deps.auditLog.query({
    objectType: input.objectType,
    objectId: input.objectId,
    limit: shows ? AUDIT_QUERY_CAP : Math.min(offset + query.limit + 1, AUDIT_QUERY_CAP),
  });
  const reached = read.slice(0, RECORD_HISTORY_REACH);
  const entries = shows ? reached.filter(shows) : reached;
  const page = entries.slice(offset, offset + query.limit);
  const hasMore = entries.length > offset + query.limit;

  const actorIds = [...new Set(page.map((entry) => entry.actorAdminUserId).filter((id): id is string => Boolean(id)))];
  const actors = actorIds.length > 0 ? await deps.adminUsers.findByIds(actorIds) : [];
  const nameOf = input.nameAdmins
    ? await input.nameAdmins(actors)
    : (admin: AdminUserRecord) => `${admin.firstName} ${admin.lastName}`.trim() || admin.email;
  const names = new Map(actors.map((admin) => [admin.id, nameOf(admin)]));

  const callers = page.map(readCallerSource);
  const stored = page.map((entry, index) => ({ before: entry.stateBefore ?? null, after: callers[index]?.after ?? null }));
  const pointers = stored.map(valueChangeIdOf);
  const recorded = input.recorded === undefined ? stored : stored.map(input.recorded);
  const ids = [...new Set(pointers.filter((id): id is string => id !== null))];
  const changes = ids.length > 0 ? await input.valueChanges(ids) : new Map<string, RecordValueChange>();
  const states = recorded.map((entry, index) => {
    const pointer = pointers[index] ?? null;
    return withStoredValues(entry, pointer === null ? null : (changes.get(pointer) ?? null));
  });
  const served = states.length > 0 ? await input.serve(states) : [];

  return {
    data: page.map((entry, index) => {
      const shown = served[index];
      return {
        id: entry.id,
        actedAt: entry.actedAt.toISOString(),
        action: entry.action,
        actor: actorOf(entry, names),
        callerSource: callers[index]?.callerSource ?? null,
        before: shown?.before ?? null,
        after: shown?.after ?? null,
        references: [...(shown?.references ?? [])],
      };
    }),
    pagination: {
      cursor: hasMore ? encodeRecordHistoryCursor(offset + query.limit) : null,
      hasMore,
      limit: query.limit,
    },
    truncated: !hasMore && read.length > RECORD_HISTORY_REACH,
  };
}
