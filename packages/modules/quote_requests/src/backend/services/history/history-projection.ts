/**
 * Feature 146 (FR-010 – FR-019; research R8; contract
 * `admin-quote-request-api.md` §3, rules H1 – H3) — the admin History read
 * model.
 *
 * Pure: the stored events, the revisions they reference (plus each
 * modification's predecessor) and three lookup directories in, structured
 * entries out. The backend composes no prose here — it returns kind codes and
 * values, and the admin renders them from its own bundle.
 *
 * Threat model T9: the directories are built by explicit mappers that copy the
 * fields the response needs and nothing else — an admin's first and last name,
 * a customer's name and e-mail — so a field added to either record later does
 * not reach the response.
 */
import {
  customFieldCarrySkipRecord,
  customFieldCarrySkipSchema,
  quoteRequestHistoryChangeSchema,
  uuidSchema,
  type AdminUserRecord,
  type CustomerAccountRecord,
  type QuoteRequestHistoryActor,
  type QuoteRequestDelivery,
  type QuoteRequestHistoryChange,
  type QuoteRequestHistoryEntry,
  type QuoteRequestHistoryEntryKind,
  type QuoteRequestHistoryPartyChange,
  type RelatedQuote,
  isUuidShape,
} from '@endora-commerce/contracts';
import type { QuoteRequestEventType } from '../../entities/quote-request-event.entity.js';
import type { QuoteRequestRevisionLine, QuoteRequestRevisionSeparator } from '../../entities/quote-request-revision.entity.js';
import { AUTOMATIC_ADMIN_CREATION_NOTE } from './constants.js';
import { historyDiff } from './history-diff.js';
import { compareDeliveries } from './history-deliveries.js';

/** The part of a stored event the projection reads. */
export interface HistoryEventInput {
  id: string;
  eventType: QuoteRequestEventType;
  actorAdminUserId: string | null;
  actorCustomerAccountId: string | null;
  actorRoleLabel: string | null;
  payload: Record<string, unknown>;
  revisionId: string | null;
  createdAt: Date;
}

/** The part of a stored revision the projection reads. */
export interface HistoryRevisionInput {
  id: string;
  revisionNumber: number;
  previousRevisionId: string | null;
  headerNoteSnapshot: string | null;
  itemsSnapshot: QuoteRequestRevisionLine[];
  /** Spec 208 — `null` or absent = recorded before separators existed. */
  separatorsSnapshot?: QuoteRequestRevisionSeparator[] | null;
}

export interface AdminActorName {
  name: string | null;
}

export interface CustomerActorName {
  name: string | null;
  email: string | null;
}

export interface HistoryDirectory {
  admins: ReadonlyMap<string, AdminActorName>;
  customers: ReadonlyMap<string, CustomerActorName>;
  /** Variant id → label; a variant missing here is labelled `null`. */
  variantLabels: ReadonlyMap<string, string>;
  /**
   * `specs/199-quote-request-parties/` T036 — id → name of the Organizations and contacts the
   * party entries name; one missing here is named `null`.
   */
  parties?: ReadonlyMap<string, string>;
}

/**
 * `specs/219-quote-base-document/` (FR-013, FR-014, research R-04) — the chain as the reader may
 * see it, from `base-quote-chain.ts`. Nothing here decides visibility: a quote the reader may not
 * open is simply not handed in.
 */
export interface HistoryChainInput {
  /** The quote this one is based on, when the reader may open it. */
  readonly base: RelatedQuote | null;
  /**
   * Whether this quote has a base at all, readable or not. Without one its creation entries carry no
   * `relatedQuote` key; with one the reader may not open, they carry `null`. Defaults to `base !== null`.
   */
  readonly hasBase?: boolean;
  /** The readable quotes based on this one: each becomes a projected `derived_quote_created` entry. */
  readonly derived: ReadonlyArray<{
    readonly quote: RelatedQuote;
    readonly createdAt: Date;
    readonly actorAdminUserId: string | null;
    readonly actorCustomerAccountId: string | null;
    /** The role the creator acted under, from the derived quote's creation event, as every admin entry shows. */
    readonly actorRoleLabel?: string | null;
  }>;
  /** Every related quote the reader may open, by id. */
  readonly readable: ReadonlyMap<string, RelatedQuote>;
  /** The oldest moment of a truncated window; a projected entry before it is left out. `null` = all. */
  readonly windowStart: Date | null;
  /**
   * `specs/228-bulk-owner-reassignment/` (FR-029, research R-12) — the quote's `quote_request.assign`
   * audit entries: each becomes a projected `assigned` entry, under the window's rule.
   */
  readonly assignments?: readonly HistoryAssignmentInput[];
}

/**
 * One `quote_request.assign` audit entry, as the history reads it: identifiers only
 * (`specs/conventions/audit-state.md`); the names are the directory's, for the reader.
 */
export interface HistoryAssignmentInput {
  /** The audit entry's id. */
  readonly id: string;
  readonly occurredAt: Date;
  /** `null` for the system. */
  readonly actorAdminUserId: string | null;
  /**
   * The author's role label, as the neighbouring entries show it: the audit log records none, so the
   * reader supplies the role the author holds now. `null` = none known.
   */
  readonly actorRoleLabel?: string | null;
  readonly fromAdminUserId: string | null;
  readonly toAdminUserId: string | null;
  /** The bulk change it was part of; `null` for a single assignment. */
  readonly operationId: string | null;
}

const NO_CHAIN: HistoryChainInput = { base: null, derived: [], readable: new Map(), windowStart: null };

/** The entries whose `relatedQuote` is the base: the creation of this quote, in its every form. */
const CREATION_KINDS: ReadonlySet<QuoteRequestHistoryEntryKind> = new Set(['created', 'created_by_admin', 'submitted', 'resubmitted']);

// ---------------------------------------------------------------------------
// Directories — the explicit mappers (T9)
// ---------------------------------------------------------------------------

/** First and last name only — never e-mail, last login, 2FA or status. */
export function adminActorDirectory(records: readonly AdminUserRecord[]): Map<string, AdminActorName> {
  return new Map(records.map((record) => [record.id, { name: fullName(record.firstName, record.lastName) }]));
}

/** Name and e-mail only (FR-017). */
export function customerActorDirectory(
  records: readonly CustomerAccountRecord[],
): Map<string, CustomerActorName> {
  return new Map(
    records.map((record) => [
      record.id,
      { name: fullName(record.firstName, record.lastName), email: record.email ?? null },
    ]),
  );
}

// ---------------------------------------------------------------------------
// Bounded revision reads
// ---------------------------------------------------------------------------

/**
 * What still has to be read so every modification in the window can be
 * diffed: the predecessor of each modification's revision — by its link, else
 * by number − 1 — unless it is already loaded. Nothing else.
 */
export function predecessorsToRead(
  events: readonly HistoryEventInput[],
  loaded: readonly HistoryRevisionInput[],
): { ids: string[]; numbers: number[] } {
  const byId = new Map(loaded.map((revision) => [revision.id, revision]));
  const loadedNumbers = new Set(loaded.map((revision) => revision.revisionNumber));
  const ids: string[] = [];
  const numbers: number[] = [];
  for (const event of events) {
    if (event.eventType !== 'modified' || event.revisionId === null) continue;
    const revision = byId.get(event.revisionId);
    if (!revision) continue;
    if (revision.previousRevisionId) {
      if (!byId.has(revision.previousRevisionId) && !ids.includes(revision.previousRevisionId)) {
        ids.push(revision.previousRevisionId);
      }
      continue;
    }
    const previous = revision.revisionNumber - 1;
    if (previous >= 1 && !loadedNumbers.has(previous) && !numbers.includes(previous)) {
      numbers.push(previous);
    }
  }
  return { ids, numbers };
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

/**
 * Order of events written in one call when their timestamps tie: the first
 * half of every pair sorts before the second.
 */
const WRITE_ORDER: Partial<Record<QuoteRequestEventType, number>> = {
  created: 0,
  'customer-accepted-revision': 0,
  'customer-rejected-revision': 0,
  'note-added': 1,
};

/**
 * `deliveries` — `specs/179-rfq-and-customer-notifications/` FR-070: event id →
 * the delivery records announcing it (`deliveriesByEvent`). An entry lists the
 * records of every event it merged; an entry with none carries no
 * `deliveries` key.
 */
export function projectHistory(
  events: readonly HistoryEventInput[],
  revisions: readonly HistoryRevisionInput[],
  directory: HistoryDirectory,
  deliveries: ReadonlyMap<string, readonly QuoteRequestDelivery[]> = new Map(),
  chain: HistoryChainInput = NO_CHAIN,
): QuoteRequestHistoryEntry[] {
  const ordered = events
    .map((event, index) => ({ event, index }))
    .sort(
      (a, b) =>
        a.event.createdAt.getTime() - b.event.createdAt.getTime() ||
        (WRITE_ORDER[a.event.eventType] ?? 2) - (WRITE_ORDER[b.event.eventType] ?? 2) ||
        a.index - b.index,
    )
    .map(({ event }) => event);

  const revisionById = new Map(revisions.map((revision) => [revision.id, revision]));
  const revisionByNumber = new Map(revisions.map((revision) => [revision.revisionNumber, revision]));

  const entries: QuoteRequestHistoryEntry[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const first = ordered[index]!;
    const next = ordered[index + 1];
    const pairKind = next && sameActor(first, next) ? pairedKind(first, next) : null;
    const group = pairKind !== null ? [first, next!] : [first];
    if (pairKind !== null) index += 1;
    entries.push(
      toEntry(group, pairKind ?? singleKind(first), { revisionById, revisionByNumber, directory, deliveries, chain }),
    );
  }
  return mergeProjected(entries, chain, directory);
}

/**
 * `specs/219-quote-base-document/` (FR-013, research R-04) — "quote B created based on this quote",
 * one per readable derived quote, computed from B's row (its creator and creation moment) and
 * merged in time order; an entry before a truncated window's start stays out with the events it
 * would sit among. The entry's ids are B's own: there is no stored event behind it.
 */
function mergeProjected(
  entries: QuoteRequestHistoryEntry[],
  chain: HistoryChainInput,
  directory: HistoryDirectory,
): QuoteRequestHistoryEntry[] {
  const projected = chain.derived
    .filter((derived) => chain.windowStart === null || derived.createdAt.getTime() >= chain.windowStart.getTime())
    .map(
      (derived): QuoteRequestHistoryEntry => ({
        id: derived.quote.id,
        eventIds: [derived.quote.id],
        kind: 'derived_quote_created',
        occurredAt: derived.createdAt.toISOString(),
        actor: actorOf(
          {
            actorAdminUserId: derived.actorAdminUserId,
            actorCustomerAccountId: derived.actorAdminUserId ? null : derived.actorCustomerAccountId,
            actorRoleLabel: derived.actorRoleLabel ?? null,
          },
          directory,
        ),
        revisionNumber: null,
        note: null,
        reason: null,
        changes: null,
        relatedQuoteRequestId: null,
        orderId: null,
        delivery: null,
        customFieldCarry: null,
        relatedQuote: derived.quote,
      }),
    );
  const assigned = (chain.assignments ?? [])
    .filter((entry) => chain.windowStart === null || entry.occurredAt.getTime() >= chain.windowStart.getTime())
    .map((entry): QuoteRequestHistoryEntry => {
      const person = (adminUserId: string | null) =>
        adminUserId === null ? null : { adminUserId, name: directory.admins.get(adminUserId)?.name ?? null };
      return {
        id: entry.id,
        eventIds: [entry.id],
        kind: 'assigned',
        occurredAt: entry.occurredAt.toISOString(),
        actor: actorOf(
          {
            actorAdminUserId: entry.actorAdminUserId,
            actorCustomerAccountId: null,
            actorRoleLabel: entry.actorAdminUserId === null ? 'System' : (entry.actorRoleLabel ?? null),
          },
          directory,
        ),
        revisionNumber: null,
        note: null,
        reason: null,
        changes: null,
        relatedQuoteRequestId: null,
        orderId: null,
        delivery: null,
        customFieldCarry: null,
        assignment: { from: person(entry.fromAdminUserId), to: person(entry.toAdminUserId), operationId: entry.operationId },
      };
    });
  projected.push(...assigned);
  if (projected.length === 0) return entries;
  // Stable: an event entry stays before a projected one of the same moment.
  return [...entries.map((entry, index) => ({ entry, index })), ...projected.map((entry, index) => ({ entry, index: entries.length + index }))]
    .sort((a, b) => Date.parse(a.entry.occurredAt) - Date.parse(b.entry.occurredAt) || a.index - b.index)
    .map(({ entry }) => entry);
}

interface ProjectionContext {
  revisionById: ReadonlyMap<string, HistoryRevisionInput>;
  revisionByNumber: ReadonlyMap<number, HistoryRevisionInput>;
  directory: HistoryDirectory;
  deliveries: ReadonlyMap<string, readonly QuoteRequestDelivery[]>;
  chain: HistoryChainInput;
}

/** Research R8's pairing table; `null` = the two do not merge. */
function pairedKind(first: HistoryEventInput, second: HistoryEventInput): QuoteRequestHistoryEntryKind | null {
  const a = first.eventType;
  const b = second.eventType;
  if (a === 'created' && b === 'submitted' && !hasSource(first)) return 'submitted';
  if (a === 'created' && b === 're-submitted' && hasSource(first)) return 'resubmitted';
  if (
    a === 'created' &&
    b === 'note-added' &&
    first.actorAdminUserId !== null &&
    second.payload['note'] === AUTOMATIC_ADMIN_CREATION_NOTE
  ) {
    return 'created_by_admin';
  }
  if (a === 'customer-accepted-revision' && b === 'approved') return 'accepted_by_customer';
  if (a === 'customer-rejected-revision' && b === 'canceled') return 'rejected_by_customer';
  if (a === 'note-added' && b === 'approved' && first.actorAdminUserId !== null) return 'approved';
  return null;
}

function singleKind(event: HistoryEventInput): QuoteRequestHistoryEntryKind {
  switch (event.eventType) {
    case 'created':
      return 'created';
    case 'submitted':
      return 'submitted';
    case 're-submitted':
      return 'resubmitted';
    case 'modified':
      return 'modified';
    case 'approved':
      return 'approved';
    case 'canceled':
      return 'canceled';
    case 'expired':
      return 'expired';
    case 'completed':
      return 'completed';
    case 'customer-accepted-revision':
      return 'accepted_by_customer';
    case 'customer-rejected-revision':
      return 'rejected_by_customer';
    case 'note-added':
      return 'note_added';
    case 'pdf-sent':
      return 'pdf_sent';
    case 'custom-field-carry-skipped':
      return 'custom_field_carry_skipped';
    case 'shared':
      return 'shared';
    // `specs/199-quote-request-parties/` — the admin history's entries; what
    // they show is T036's.
    case 'parties-changed':
      return 'parties_changed';
    case 'parties-filled':
      return 'parties_filled';
    // `specs/219-quote-base-document/` (FR-058) — closed by the share of a derived quote.
    case 'superseded':
      return 'superseded';
    // Issue #3558 — its line is named in `note`.
    case 'variant-completed':
      return 'variant_completed';
  }
}

function toEntry(
  group: HistoryEventInput[],
  kind: QuoteRequestHistoryEntryKind,
  ctx: ProjectionContext,
): QuoteRequestHistoryEntry {
  const first = group[0]!;
  const deliveries = group.flatMap((event) => ctx.deliveries.get(event.id) ?? []).sort(compareDeliveries);
  return {
    id: first.id,
    eventIds: group.map((event) => event.id),
    kind,
    occurredAt: first.createdAt.toISOString(),
    actor: actorOf(first, ctx.directory),
    revisionNumber: revisionNumberOf(group, ctx),
    note:
      kind === 'approved' || kind === 'note_added'
        ? noteOf(group)
        : kind === 'variant_completed'
          ? firstString(group, 'productName')
          : null,
    reason:
      kind === 'canceled' || kind === 'rejected_by_customer' ? firstString(group, 'reason') : null,
    changes: kind === 'modified' ? changesOf(first, ctx) : kind === 'variant_completed' ? movedValidity(first) : null,
    // `specs/219-quote-base-document/` (admin-api.md §6) — the source's id only when readable.
    relatedQuoteRequestId:
      kind === 'resubmitted' || kind === 'created' || kind === 'submitted'
        ? readableId(firstUuid(group, 'sourceRfqId'), ctx.chain)
        : null,
    orderId: kind === 'completed' ? firstUuid(group, 'orderId') : null,
    delivery: kind === 'pdf_sent' ? deliveryOf(first) : null,
    customFieldCarry: kind === 'custom_field_carry_skipped' ? customFieldCarryOf(first) : null,
    ...(kind === 'parties_changed' || kind === 'parties_filled' ? { parties: partyChangesOf(first, ctx.directory) } : {}),
    ...(deliveries.length > 0 ? { deliveries } : {}),
    ...(CREATION_KINDS.has(kind) && (ctx.chain.hasBase ?? ctx.chain.base !== null) ? { relatedQuote: ctx.chain.base } : {}),
    ...(kind === 'superseded' ? { relatedQuote: readableQuote(firstUuid(group, 'supersededByRfqId'), ctx.chain) } : {}),
  };
}

/** `id` when the reader may open that quote, else `null`. */
function readableId(id: string | null, chain: HistoryChainInput): string | null {
  return readableQuote(id, chain)?.id === undefined ? null : id;
}

function readableQuote(id: string | null, chain: HistoryChainInput): RelatedQuote | null {
  return id === null ? null : (chain.readable.get(id.toLowerCase()) ?? null);
}

const PARTIES = ['contact', 'branch', 'payer'] as const;

/**
 * `specs/199-quote-request-parties/` T036 — what a party write changed, from its payload
 * (`{ contact|branch|payer: { before, after } }`, written by `change_parties`). Read field by
 * field: a party that is not well formed is left out.
 */
function partyChangesOf(event: HistoryEventInput, directory: HistoryDirectory): QuoteRequestHistoryPartyChange[] {
  const payload = event.payload as Record<string, unknown>;
  const ref = (value: unknown): { id: string; name: string | null } | null | undefined => {
    if (value === null) return null;
    if (typeof value !== 'string' || !isUuidShape(value)) return undefined;
    return { id: value, name: directory.parties?.get(value) ?? null };
  };
  const out: QuoteRequestHistoryPartyChange[] = [];
  for (const party of PARTIES) {
    const change = payload[party];
    if (change === null || typeof change !== 'object') continue;
    const before = ref((change as Record<string, unknown>)['before']);
    const after = ref((change as Record<string, unknown>)['after']);
    if (before === undefined || after === undefined) continue;
    out.push({ party, before, after });
  }
  return out;
}

/**
 * The ids the party entries of `events` name (T036), for the caller to read names of — split by
 * party, because a payer is named under the system scope (PQ-3 = A) while a branch is named only
 * to an operator who reaches it (checkpoint A, security warn 1).
 */
export function partyIdsOf(events: readonly HistoryEventInput[]): { payers: string[]; branches: string[]; contacts: string[] } {
  const ids = { payer: new Set<string>(), branch: new Set<string>(), contact: new Set<string>() };
  for (const event of events) {
    if (event.eventType !== 'parties-changed' && event.eventType !== 'parties-filled') continue;
    const payload = event.payload as Record<string, unknown>;
    for (const party of PARTIES) {
      const change = payload[party];
      if (change === null || typeof change !== 'object') continue;
      for (const side of ['before', 'after'] as const) {
        const id = (change as Record<string, unknown>)[side];
        if (typeof id !== 'string' || !isUuidShape(id)) continue;
        ids[party].add(id);
      }
    }
  }
  return { payers: [...ids.payer], branches: [...ids.branch], contacts: [...ids.contact] };
}

/**
 * Feature 162 — the Sales Opportunity a value came from and every key not
 * carried, with its reason. Read field by field, as `deliveryOf` reads its
 * payload: a skip that is not well formed is left out, and a source that is
 * not one — or nothing left to name — reads as none.
 */
function customFieldCarryOf(event: HistoryEventInput): QuoteRequestHistoryEntry['customFieldCarry'] {
  const source = event.payload['source'];
  if (typeof source !== 'object' || source === null) return null;
  const { entityType, recordId, reference } = source as Record<string, unknown>;
  if (
    entityType !== 'opportunity' ||
    !uuidSchema.safeParse(recordId).success ||
    typeof reference !== 'string'
  ) {
    return null;
  }
  const raw = Array.isArray(event.payload['skipped']) ? (event.payload['skipped'] as unknown[]) : [];
  const skipped = raw.flatMap((item) => {
    const parsed = customFieldCarrySkipSchema.safeParse(item);
    return parsed.success ? [customFieldCarrySkipRecord(parsed.data)] : [];
  });
  if (skipped.length === 0) return null;
  return { source: { entityType, recordId: recordId as string, reference }, skipped };
}

/**
 * Feature 153 (owner answer Q4) — who the quote PDF was e-mailed to, with which
 * template and in which language. Read field by field: a stored payload is
 * untrusted, and a value of the wrong type is left out rather than echoed.
 */
function deliveryOf(event: HistoryEventInput): NonNullable<QuoteRequestHistoryEntry['delivery']> {
  const payload = event.payload;
  const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
  const recipients = Array.isArray(payload['recipients'])
    ? (payload['recipients'] as unknown[]).filter((value): value is string => typeof value === 'string' && value !== '')
    : [];
  return {
    recipients,
    templateName: text(payload['templateName']),
    language: text(payload['language']),
    message: text(payload['message']),
  };
}

/** H2 — the acting party, never the requester. */
function actorOf(
  event: Pick<HistoryEventInput, 'actorAdminUserId' | 'actorCustomerAccountId' | 'actorRoleLabel'>,
  directory: HistoryDirectory,
): QuoteRequestHistoryActor {
  const recordedRole = event.actorRoleLabel ?? null;
  if (event.actorAdminUserId) {
    return {
      kind: 'admin',
      adminUserId: event.actorAdminUserId,
      name: directory.admins.get(event.actorAdminUserId)?.name ?? null,
      recordedRole,
    };
  }
  if (event.actorCustomerAccountId) {
    const customer = directory.customers.get(event.actorCustomerAccountId);
    return {
      kind: 'customer',
      customerAccountId: event.actorCustomerAccountId,
      name: customer?.name ?? null,
      email: customer?.email ?? null,
      recordedRole,
    };
  }
  if (recordedRole === 'System') return { kind: 'system' };
  return { kind: 'unknown', recordedRole };
}

function revisionNumberOf(group: HistoryEventInput[], ctx: ProjectionContext): number | null {
  for (const event of group) {
    const revision = event.revisionId ? ctx.revisionById.get(event.revisionId) : undefined;
    if (revision) return revision.revisionNumber;
  }
  for (const event of group) {
    const value = event.payload['revisionNumber'];
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  }
  return null;
}

/** The typed note of an entry — never the automatic creation sentence. */
function noteOf(group: HistoryEventInput[]): string | null {
  const note = firstString(group, 'note');
  return note === AUTOMATIC_ADMIN_CREATION_NOTE ? null : note;
}

/** H3 — the diff against the previous revision, plus the validity (and validity-days) change of the payload. */
function changesOf(event: HistoryEventInput, ctx: ProjectionContext): QuoteRequestHistoryChange[] {
  const changes: QuoteRequestHistoryChange[] = [];
  const revision = event.revisionId ? ctx.revisionById.get(event.revisionId) : undefined;
  if (revision) {
    const previous = revision.previousRevisionId
      ? ctx.revisionById.get(revision.previousRevisionId)
      : ctx.revisionByNumber.get(revision.revisionNumber - 1);
    if (previous) {
      changes.push(
        ...historyDiff(
          {
            headerNote: previous.headerNoteSnapshot ?? null,
            items: previous.itemsSnapshot ?? [],
            separators: previous.separatorsSnapshot ?? null,
          },
          {
            headerNote: revision.headerNoteSnapshot ?? null,
            items: revision.itemsSnapshot ?? [],
            separators: revision.separatorsSnapshot ?? null,
          },
          ctx.directory.variantLabels,
        ),
      );
    }
  }
  changes.push(...validityChange(event));
  // `specs/192-quote-request-draft-share/` (R-10) — the days an unshared quote
  // will carry once shared; read field by field, as the validity above.
  const validityDays = event.payload['validityDays'];
  if (validityDays !== null && typeof validityDays === 'object') {
    const { before, after } = validityDays as Record<string, unknown>;
    const parsed = quoteRequestHistoryChangeSchema.safeParse({ kind: 'validity_days', before, after });
    if (parsed.success) changes.push(parsed.data);
  }
  return changes;
}

/** The deadline the event moved, from its payload; empty when it moved none. */
function validityChange(event: HistoryEventInput): QuoteRequestHistoryChange[] {
  const validity = event.payload['validity'];
  if (validity === null || typeof validity !== 'object') return [];
  const { before, after } = validity as Record<string, unknown>;
  const parsed = quoteRequestHistoryChangeSchema.safeParse({ kind: 'validity', before, after });
  return parsed.success ? [parsed.data] : [];
}

/** Issue #3558 — a completed line lists a change only when it moved the deadline; an empty list would say "no changes". */
function movedValidity(event: HistoryEventInput): QuoteRequestHistoryChange[] | null {
  const change = validityChange(event);
  return change.length > 0 ? change : null;
}

function sameActor(a: HistoryEventInput, b: HistoryEventInput): boolean {
  return (
    (a.actorAdminUserId ?? null) === (b.actorAdminUserId ?? null) &&
    (a.actorCustomerAccountId ?? null) === (b.actorCustomerAccountId ?? null)
  );
}

function hasSource(event: HistoryEventInput): boolean {
  return typeof event.payload['sourceRfqId'] === 'string';
}

function firstString(group: HistoryEventInput[], key: string): string | null {
  for (const event of group) {
    const value = event.payload[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

function firstUuid(group: HistoryEventInput[], key: string): string | null {
  const value = firstString(group, key);
  return value !== null && isUuidShape(value) ? value : null;
}

function fullName(firstName: string | null | undefined, lastName: string | null | undefined): string | null {
  const name = [firstName, lastName]
    .map((part) => (part ?? '').trim())
    .filter((part) => part.length > 0)
    .join(' ');
  return name.length > 0 ? name : null;
}
