import {
  MERGE_UNATTRIBUTED_MODULE,
  describeUndeclaredReferences,
  undeclaredReferencesOf,
  ORGANIZATION_MERGE_PHASES,
  RECORD_MERGE_HOST_STRUCTURE_KEY,
  type OrganizationMergePreview,
  type RecordMergeChoice,
  type RecordMergeStepView,
  type RecordMergeRecordView,
} from '@endora-commerce/contracts';

/**
 * Pure helpers of the merge screens (`specs/192-organization-merge/` T076):
 * what a refusal says, whether a merge may still be cancelled, and the steps
 * grouped by phase. No React here, so the rules are tested without a DOM.
 */

/** The admin translation lookup: `(scope, key, params)`; an unknown key answers `scope.key`. */
export type Translate = (scope: string, key: string, params?: Record<string, string | number>) => string;

/** The code the start is refused with while a present module cannot move its rows yet. */
export const PARTICIPATION_INCOMPLETE = 'RECORD_MERGE_PARTICIPATION_INCOMPLETE';

const resolved = (t: Translate, scope: string, key: string, params?: Record<string, string | number>): string | null => {
  const value = t(scope, key, params);
  return value === `${scope}.${key}` ? null : value;
};

/** A module's display name from its own bundle (`module.name`), else its id. */
export function moduleName(t: Translate, moduleId: string): string {
  if (moduleId === MERGE_UNATTRIBUTED_MODULE) return t('organizations', 'merge.flow.incomplete.unknownModule');
  return resolved(t, moduleId, 'module.name') ?? moduleId;
}

/**
 * A permission's label as the roles screen shows it — the owning module's
 * `adminRoles.permission.<code>`, the owner being the code's prefix — or the
 * code itself when no bundle names it.
 */
export function permissionLabel(t: Translate, code: string): string {
  const owner = code.includes(':') ? code.slice(0, code.indexOf(':')) : code;
  return resolved(t, owner, `adminRoles.permission.${code}`) ?? code;
}

/**
 * A refusal's sentence, in the reader's language. A code the merge words for
 * itself is `merge.error.<CODE>` in `organizations` and comes first (a
 * finalize stopped on `CUSTOM_FIELD_VALUE_INVALID`, whose general sentence is
 * `custom_fields`'); otherwise the platform's codes live in the `core` bundle,
 * the host's in `organizations`, and a participant's in its own module's
 * bundle (`details.module`), where a conflict's own sentence comes first;
 * a code no bundle knows shows as is.
 */
export function refusalMessage(t: Translate, refusal: { code: string; details?: Record<string, unknown> | undefined }): string {
  const details = refusal.details ?? {};
  const modules = Array.isArray(details['modules']) ? (details['modules'] as unknown[]).map(String) : [];
  const module = typeof details['module'] === 'string' ? details['module'] : null;
  const params: Record<string, string> = {
    modules: modules.map((id) => moduleName(t, id)).join(', '),
    module: module === null ? '' : moduleName(t, module),
  };
  // A code the merge words for itself, with what to do about it here — one
  // whose general sentence (another module's) says nothing of a merge.
  const own = resolved(t, 'organizations', `merge.error.${refusal.code}`, params);
  if (own !== null) return own;
  // A participant's conflict says itself what stands in the way, when it has a sentence.
  const conflict = details['conflict'];
  if (module !== null && typeof conflict === 'string') {
    const said = noticeMessage(t, 'conflict', module, { code: conflict, details });
    if (said !== conflict) return said;
  }
  const key = `errors.${refusal.code}`;
  const token = typeof details['code'] === 'string' ? details['code'] : null;
  const scopes = ['core', ...(module === null ? [] : [module]), 'organizations'];
  for (const scope of scopes) {
    if (token !== null) {
      const specific = resolved(t, scope, `${key}.${token}`, params);
      if (specific !== null) return specific;
    }
    const general = resolved(t, scope, key, params);
    if (general !== null) return general;
  }
  return refusal.code;
}

/** Detail values a notice sentence may name: strings and numbers only, never a list of ids. */
function noticeParams(details: Record<string, unknown> | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(details ?? {})) {
    if (typeof value === 'string' || typeof value === 'number') out[key] = value;
  }
  return out;
}

/**
 * A participant's preview warning or conflict, in words. Participants add codes
 * this screen was not built with, so the sentence is looked up generically:
 * `merge.<kind>.<CODE>` in the participant's own bundle, then in this module's
 * (which carries the sentences of the participants shipped with the platform),
 * then the other kind's, then `errors.<CODE>` in `core`; a code nobody translated shows as itself. The
 * template may name any string or number of `details` (`{count}`).
 */
export function noticeMessage(
  t: Translate,
  kind: 'warning' | 'conflict',
  moduleId: string,
  notice: { code: string; details?: Record<string, unknown> | undefined },
): string {
  const params = noticeParams(notice.details);
  // A participant may report one code as either kind; the other kind's sentence is the next best.
  const other = kind === 'warning' ? 'conflict' : 'warning';
  return (
    resolved(t, moduleId, `merge.${kind}.${notice.code}`, params) ??
    resolved(t, 'organizations', `merge.${kind}.${notice.code}`, params) ??
    resolved(t, moduleId, `merge.${other}.${notice.code}`, params) ??
    resolved(t, 'organizations', `merge.${other}.${notice.code}`, params) ??
    resolved(t, 'core', `errors.${notice.code}`, params) ??
    notice.code
  );
}

/**
 * A participant or a step, named by its module — with the module's own words
 * for the part (`merge.participation.<key>` in its bundle) when it has more
 * than one, and never by its key, which is an identifier, not a label.
 */
export function participantLabel(t: Translate, moduleId: string, key: string): string {
  const name = moduleName(t, moduleId);
  const part = resolved(t, moduleId, `merge.participation.${key}`);
  return part === null ? name : `${name} — ${part}`;
}

/** May the operator start? Only a preview with no refusal. */
export function canStart(preview: OrganizationMergePreview | null): boolean {
  return preview !== null && preview.refusals.length === 0;
}

/**
 * Is an offered field locked to the survivor's value? Only when the preview
 * said the administrator may not change it (`specs/193-admin-form-extensions/`
 * T107): a field it did not judge stays a choice, and the start answers.
 */
export function isLockedField(field: OrganizationMergePreview['fields'][number]): boolean {
  return field.writable === false;
}

/**
 * The choices the review step opens with: each field's default, except a
 * locked field, which keeps the survivor's value whatever its default — so a
 * start never takes a value the admin may not write (T107).
 */
export function initialFieldChoices(preview: OrganizationMergePreview): Record<string, RecordMergeChoice> {
  return Object.fromEntries(preview.fields.map((field) => [field.code, isLockedField(field) ? 'survivor' : field.default]));
}

/**
 * The combined order-confirmation e-mails the administrator may not change,
 * said before the start (issue #2169): only when the preview judged them not
 * writable. The union is never a choice, so nothing on the screen avoids it;
 * the row names who can start the merge. Not the control: Next and Merge stay
 * enabled, and the start's `403` is what refuses.
 */
export function emailUnionNotice(preview: OrganizationMergePreview): { readonly permission: string | null } | null {
  const union = preview.orderConfirmationEmails;
  if (union === undefined || union.writable) return null;
  return { permission: union.permission ?? null };
}

/** The modules the start waits for (`RECORD_MERGE_PARTICIPATION_INCOMPLETE`), from the preview. */
export function incompleteModules(preview: OrganizationMergePreview): readonly string[] {
  if (preview.incomplete.length > 0) return preview.incomplete;
  const refusal = preview.refusals.find((r) => r.code === PARTICIPATION_INCOMPLETE);
  const modules = refusal?.details?.['modules'];
  return Array.isArray(modules) ? modules.map(String) : [];
}

const sumOf = (counts: Readonly<Record<string, number>> | undefined): number =>
  Object.values(counts ?? {}).reduce((a, b) => a + b, 0);

/**
 * What one participant moves: the rows the operator still sees, and apart the
 * soft-deleted ones that move with them — which `counts` includes, so they are
 * taken out of it here rather than shown as records the duplicate seems to hold.
 */
export function participantCounts(participant: {
  readonly counts: Readonly<Record<string, number>>;
  readonly deletedCounts?: Readonly<Record<string, number>> | undefined;
}): { visible: number; deleted: number } {
  const deleted = sumOf(participant.deletedCounts);
  return { visible: Math.max(0, sumOf(participant.counts) - deleted), deleted };
}

/**
 * Whether the preview lists a participant: one that moves something, has
 * deleted rows, a conflict or a warning. The rest move nothing and only
 * lengthen the list; the progress view still shows every step.
 */
export function shownInPreview(participant: Parameters<typeof participantCounts>[0] & {
  readonly conflicts: readonly unknown[];
  readonly warnings: readonly unknown[];
}): boolean {
  const { visible, deleted } = participantCounts(participant);
  return visible > 0 || deleted > 0 || participant.conflicts.length > 0 || participant.warnings.length > 0;
}

/** Rows the operator sees that would follow the survivor, over every participant. */
export function totalMoving(preview: OrganizationMergePreview): number {
  return preview.participants.reduce((sum, participant) => sum + participantCounts(participant).visible, 0);
}

/**
 * Can this merge still be cancelled? Only while it runs or needs attention and
 * no step has started moving records — the rule the server applies, so the
 * button is not offered where it would be refused.
 */
export function isCancellable(merge: Pick<RecordMergeRecordView, 'state' | 'steps'>): boolean {
  if (merge.state !== 'running' && merge.state !== 'needs_attention') return false;
  // A step named without its count (issue #2071) is judged by its state; the server holds the rest.
  return merge.steps.every((step) => (step.state === 'pending' || step.state === 'deferred') && (step.movedCount ?? 0) === 0);
}

export interface MergePhaseView {
  readonly phase: string;
  readonly steps: readonly RecordMergeStepView[];
  /** `done` when every step is done or deferred; `failed` when one failed; `running` when one runs; else `pending`. */
  readonly state: 'pending' | 'running' | 'done' | 'failed';
}

/**
 * The steps in phase order, the host's own `finalize` last with no step of its
 * own: it is done when the merge completed. A phase with no step is left out,
 * except `finalize`.
 */
export function phasesOf(merge: Pick<RecordMergeRecordView, 'state' | 'steps'>): MergePhaseView[] {
  const out: MergePhaseView[] = [];
  for (const phase of ORGANIZATION_MERGE_PHASES) {
    if (phase === 'finalize') {
      out.push({ phase, steps: [], state: merge.state === 'completed' ? 'done' : 'pending' });
      continue;
    }
    const steps = merge.steps.filter((step) => step.phase === phase);
    if (steps.length === 0) continue;
    const state = steps.some((s) => s.state === 'failed')
      ? 'failed'
      : steps.every((s) => s.state === 'done' || s.state === 'deferred')
        ? 'done'
        : steps.some((s) => s.state === 'running' || s.state === 'done')
          ? 'running'
          : 'pending';
    out.push({ phase, steps, state });
  }
  return out;
}

/** How far the merge is: finished steps (done or deferred) of all, finalize counted as one. */
export function progressOf(merge: Pick<RecordMergeRecordView, 'state' | 'steps'>): { done: number; total: number } {
  const done = merge.steps.filter((s) => s.state === 'done' || s.state === 'deferred').length + (merge.state === 'completed' ? 1 : 0);
  return { done, total: merge.steps.length + 1 };
}

/** Whether a step is the host's own structure work rather than a module's. */
export function isHostStep(step: Pick<RecordMergeStepView, 'key'>): boolean {
  return step.key === RECORD_MERGE_HOST_STRUCTURE_KEY;
}

/**
 * What `fieldValueText` names a value with beyond this module's own bundle
 * (issue #2132): the whole translation lookup, since the fulfilment
 * strategies' labels are `core`'s (`fulfilment.strategy.<code>`, the words of
 * the kit's strategy picker), and the customer groups' names by id, as
 * `customer_accounts`' admin API lists them.
 */
export interface FieldValueLookups {
  readonly translate?: Translate | undefined;
  readonly customerGroupNames?: ReadonlyMap<string, string> | undefined;
}

/**
 * The customer groups the preview's `customerGroupId` row names, so the screen
 * asks for their names only when there is one to name.
 */
export function customerGroupIdsOf(preview: Pick<OrganizationMergePreview, 'fields'>): string[] {
  const field = preview.fields.find((f) => f.code === 'customerGroupId');
  if (field === undefined) return [];
  return [field.survivor, field.loser].filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * A value of a field the operator chooses between, as one line of text; `null`
 * when empty. A customer group is named, and one the lookup does not hold — it
 * was deleted, or its list could not be read — shows as its id; a strategy
 * code no bundle labels shows as itself.
 */
export function fieldValueText(
  code: string,
  value: unknown,
  own: (key: string, params?: Record<string, string | number>) => string,
  lookups: FieldValueLookups = {},
): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (code === 'vatStatus' && typeof value === 'string') return own(`vatStatus.${value}`);
  if (code === 'customerGroupId' && typeof value === 'string') return lookups.customerGroupNames?.get(value) ?? value;
  if (code === 'registeredAddress' && typeof value === 'object') {
    const a = value as Record<string, unknown>;
    const parts = [a['street'], [a['postalCode'], a['city']].filter(Boolean).join(' '), a['country']]
      .map((part) => (typeof part === 'string' ? part.trim() : ''))
      .filter((part) => part.length > 0);
    return parts.length > 0 ? parts.join(', ') : null;
  }
  if (code === 'fulfilmentStrategy' && typeof value === 'object') {
    const f = value as { strategy?: unknown; warehouseOrder?: unknown };
    if (f.strategy === null || f.strategy === undefined) return null;
    const strategy = String(f.strategy);
    const label = (lookups.translate === undefined ? null : resolved(lookups.translate, 'core', `fulfilment.strategy.${strategy}`)) ?? strategy;
    const warehouses = Array.isArray(f.warehouseOrder) ? f.warehouseOrder.length : 0;
    return warehouses > 0 ? own('merge.value.fulfilmentWithWarehouses', { strategy: label, count: warehouses }) : label;
  }
  if (Array.isArray(value)) return value.length > 0 ? value.map(String).join(', ') : null;
  if (typeof value === 'boolean') return own(value ? 'merge.value.yes' : 'merge.value.no');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * A start the platform's field-rule check refused (`specs/193-admin-form-extensions/`
 * D-300.28), mapped onto the merge screen: per offered field code, the message
 * its choice row shows; and the e-mail union's own refusal, which is not a
 * choice and has its own remedy. `null` when the error is not such a refusal.
 */
export interface MergeFieldRefusals {
  /** Merge field code → the row's message. */
  readonly fields: Readonly<Record<string, string>>;
  /** The combined order-confirmation e-mails: a validation refusal, or the permission the admin lacks. */
  readonly union: { readonly message: string; readonly permission: string | null } | null;
}

/** The field-set key a refusal names → the merge field code whose row it belongs to. */
const MERGE_ROW_OF: Readonly<Record<string, string>> = {
  name: 'name',
  taxId: 'taxId',
  vatStatus: 'vatStatus',
  registeredAddress: 'registeredAddress',
  fulfilmentStrategy: 'fulfilmentStrategy',
  fulfilmentStrategyWarehouseOrder: 'fulfilmentStrategy',
};

/**
 * `offered` is the field codes the review step shows a row for; a refused path
 * whose row is not shown (or that names no merge field at all, such as a slot)
 * cannot be marked, and when nothing can, this is `null` so the screen says the
 * envelope's message where the start failed rather than returning to a review
 * step that marks nothing. The union always has its own row.
 */
export function mergeFieldRefusals(
  error: { readonly code: string; readonly details?: unknown },
  forbiddenMessage: string,
  offered?: ReadonlySet<string>,
): MergeFieldRefusals | null {
  const forbidden = error.code === 'FIELD_WRITE_FORBIDDEN';
  if (!forbidden && error.code !== 'FIELD_RULE_VIOLATION') return null;
  if (!Array.isArray(error.details)) return null;
  const fields: Record<string, string> = {};
  let union: MergeFieldRefusals['union'] = null;
  for (const raw of error.details as readonly { path?: unknown; message?: unknown; permission?: unknown }[]) {
    const path = typeof raw.path === 'string' ? raw.path : '';
    const message = forbidden ? forbiddenMessage : typeof raw.message === 'string' ? raw.message : '';
    if (path === 'orderConfirmationEmails') {
      union ??= { message, permission: forbidden && typeof raw.permission === 'string' ? raw.permission : null };
      continue;
    }
    const row = MERGE_ROW_OF[path];
    if (row !== undefined && (offered === undefined || offered.has(row))) fields[row] ??= message;
  }
  if (Object.keys(fields).length === 0 && union === null) return null;
  return { fields, union };
}

/**
 * The custom-field values the start refused (`CUSTOM_FIELD_VALUE_INVALID`, one
 * `{ path, issue }` per field — `specs/223-project-value-and-parties/` FR-046,
 * such as the merged-away record's stored value of a field since marked as a
 * web address): field key → the refusal, which names the field. Only keys the
 * review step shows a row for; `null` when none is, so the screen says the
 * envelope's message where the start failed.
 */
export function mergeCustomFieldRefusals(
  error: { readonly code: string; readonly details?: unknown },
  offered: ReadonlySet<string>,
): Readonly<Record<string, string>> | null {
  if (error.code !== 'CUSTOM_FIELD_VALUE_INVALID' || !Array.isArray(error.details)) return null;
  const fields: Record<string, string> = {};
  for (const raw of error.details as readonly { path?: unknown; issue?: unknown }[]) {
    if (typeof raw.path !== 'string' || !offered.has(raw.path)) continue;
    fields[raw.path] ??= typeof raw.issue === 'string' ? raw.issue : '';
  }
  return Object.keys(fields).length > 0 ? fields : null;
}

/**
 * The undeclared references of a refused start, as text the operator passes on
 * to whoever maintains the shop: `my_module: MyEntity.organizationId, …`; `''`
 * when the refusal names none.
 */
export function undeclaredReferencesText(preview: OrganizationMergePreview): string {
  const refusal = preview.refusals.find((r) => r.code === 'RECORD_MERGE_PARTICIPATION_INCOMPLETE');
  return refusal === undefined ? '' : describeUndeclaredReferences(undeclaredReferencesOf(refusal));
}
