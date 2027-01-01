import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import {
  webAddressHref,
  type CustomFieldAdminAccess,
  type CustomFieldDefinitionDto,
  type EditorSaveSessionHandle,
  type SupportedEntityType,
} from '@endora-commerce/contracts';
// `apiClient` comes through the kit's published `lib` **barrel** rather than
// through `../../lib/api-client.js` — see the note in
// `../sales-channel-picker/SalesChannelPicker.tsx`: the barrel is the only
// spelling `vi.mock` can name from outside the package.
import { ApiError, apiClient } from '../../lib/index.js';
import { Alert, AlertDescription } from '../../ui/alert.js';
import { Button } from '../../ui/button.js';
import { DateInput } from '../../ui/date-input.js';
import { DecimalInput } from '../../ui/decimal-input.js';
import { EditorSection, type EditorSectionChrome, type EditorSectionHeading } from '../../ui/editor-section.js';
import { Input } from '../../ui/input.js';
import { Label } from '../../ui/label.js';
import { Select } from '../../ui/select.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { resolveCustomFieldLabel } from '../custom-field-filters/custom-field-filter-chips.js';
import { INERT_SAVE_SESSION, useSaveParticipant } from '../../save-session/SaveSessionProvider.js';
import type { SaveParticipantHandlers } from '../../save-session/session-store.js';
import { WebAddressLink } from './WebAddressLink.js';

export interface CustomFieldValuesPanelProps {
  entityType: SupportedEntityType;
  /** Current stored values for the host record. */
  values: Record<string, unknown>;
  /**
   * Feature 223 — the bag the record **holds**, for a host that feeds its unsaved edits back
   * through `values` (the stored bag with its draft over it). A web-address field links only a
   * stored value, so it must not follow the text being typed; it follows this bag, which the host
   * moves when its write (a page Save included) succeeds. `values` when omitted — right for a
   * host whose `values` is the stored bag.
   */
  storedValues?: Record<string, unknown>;
  /**
   * Persist the edited bag. Host owns the write (its own endpoint). A field the
   * operator cleared is in the bag as `null` (an empty string for text, an
   * empty array for a multiselect) — never `undefined`, which JSON would drop
   * and the server would read as "not edited". The bag carries only the keys of
   * `edit`-level definitions (feature 175) whose value the operator changed from
   * the one the panel loaded (issue #1007); every other stored value is left to
   * the server's merge. Forward the bag as it is. Omit it,
   * and pass `onChange`, to embed the fields in a form of the host's own: the
   * panel then renders no button and the host submits the bag with its form.
   */
  save?: (values: Record<string, unknown>) => Promise<void>;
  /**
   * Told the edited bag — its changed `edit`-level keys, as `save` is — on every
   * change. With no `save`, this is the only way the values leave the panel (the
   * embedded mode).
   */
  onChange?: (values: Record<string, unknown>) => void;
  /**
   * A refusal per field, keyed by definition key, shown at that field. The
   * host owns the write, so the host is who learns which field was refused.
   * The field's input is marked `aria-invalid` and described by the message
   * (issue #2061), so a host's "focus the first invalid control" reaches it.
   * The message is not a live region: the host's own refusal region announces
   * the refusal — or, with `save`, the panel's own save error does — once.
   */
  fieldErrors?: Readonly<Record<string, string>>;
  /**
   * The language field and option labels are shown in, falling back to the
   * definition's default label. The admin's own language when omitted (issue #1808;
   * it was `en`, which showed a Polish operator the default label).
   */
  language?: string;
  /**
   * Feature 180 (FR-062, OQ-11 = A) — the host editor's save session. Given one, the panel
   * takes part in the page's one Save as a **host-owned section** (under the session's
   * `hostModule`) and renders no Save of its own: the page Save writes it through `save`,
   * after the host's own write. Without one, the panel is unchanged.
   */
  saveSession?: EditorSaveSessionHandle;
  /**
   * Show every field as a value with no input, as an `edit`-level definition is shown at `read`
   * — for an operator who may not write the host record (feature 180, WP-7: a page Save that
   * would never write the bag must not offer to edit it). `false` when omitted, as before.
   */
  readOnly?: boolean;
  /**
   * Issue #1437 (DS-03) — a section of the host's card by default: a heading and the fields, no
   * frame. `card` for a panel that stands alone on a page, with no card around it. A mount that
   * sets the chrome (`<AdminZone chrome="card">`) decides it when this is omitted.
   */
  chrome?: EditorSectionChrome;
  /** The heading level — `h2` by default; `h3` inside a card or section that has its own title. */
  titleAs?: EditorSectionHeading;
  /**
   * The entity type's definitions, when the host has read them already (issue #2005: a note
   * thread reads them once for its composer, its edit form and its value lines). Given, the panel
   * asks for none; omitted, it reads them itself, as before.
   */
  definitions?: readonly CustomFieldDefinitionDto[];
  /**
   * The prefix of each input's `id` — `cf` by default (`cf-<key>`). A host that shows two panels at
   * once (a composer and an edit form) gives each its own, so no two inputs share an id.
   */
  fieldIdPrefix?: string;
}

type Bag = Record<string, unknown>;

/** Whether two stored values are the same value (they are JSON on the wire). */
function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

/** The keys of `keys` whose value in `bag` differs from the one in `baseline`, with that value. */
function changedOf(bag: Bag, baseline: Bag, keys: ReadonlySet<string>): Bag {
  return Object.fromEntries(
    Object.entries(bag).filter(([key, value]) => keys.has(key) && !sameValue(value, baseline[key])),
  );
}

/**
 * Reusable admin panel that renders custom-field value inputs for one host
 * record (feature 055). Fetches the entity type's definitions and maps each
 * `valueType` to a design-system input; the host page supplies `save`.
 *
 * **It is a published component, not a zone contribution** (feature 091, P4e;
 * `admin-component-contribution.md` §9.1). Its props are
 * `(entityType, values, save)` — data in, edited data back — so each of its four
 * call sites hands it the **host's own** stored bag and the host's own writer:
 * `customFieldValues` is a column on the host's row and the host owns the
 * endpoint that writes it, `quote_requests`' optimistic-concurrency header
 * included. Principle XIV working as designed is what puts it there. So the
 * reach was never *"the owner mounts its screen fragment in the consumer's
 * screen"* — nothing here is the owner's code.
 *
 * **The request is built here**, on P2's terms: one `GET` for the definitions,
 * off the published `apiClient` and the owner's contract types, which both sides
 * already compile. No admin API client of another module's crosses the seam, and
 * the two strings come out of `core`, so R6 (as R-1 reads it) is satisfied by
 * construction rather than by exception.
 *
 * **A failed definitions load is not an empty entity type.** The
 * `defs.length === 0` return below used to sit **above** the error `Alert`, so
 * the panel rendered nothing either way and an operator could not tell a broken
 * request from "no custom fields are defined for this entity type". The empty
 * return is now conditional on the load having actually answered.
 *
 * The old ordering was argued to be accidentally right for one case — a 503
 * from a switched-off `custom_fields` — and that case does not exist.
 * `custom_fields` declares `activation.nonDeactivatable`, which since issue #258
 * makes it a **required** module: `requiredModulesFrom` puts it in the
 * composition's required set, `composeModules` refuses a composition that would
 * reach its boot phase without it, and D-69 refuses every disable and every
 * uninstall. A platform that cannot serve this endpoint does not boot, so
 * `MODULE_DISABLED` is unreachable here and there is no branch to preserve for
 * it.
 *
 * **Embedded mode** (feature 143). A create form has no record to save a bag
 * against, and a second button inside a form is a second way to submit half of
 * it. With `onChange` and no `save` the panel is the same fields and no
 * button: the host keeps the bag and sends it with its own request.
 * `fieldErrors` and `language` are optional in both modes and change nothing
 * for a caller that passes neither.
 *
 * **A cleared field is `null`, not `undefined`** (issue #176). The hosts send
 * the bag as JSON, which omits a key whose value is `undefined`, and the
 * server's merge reads an absent key as "not edited" and keeps the stored
 * value — so a cleared number, date or choice used to save successfully and
 * change nothing. `null` survives serialisation and is what the merge reads as
 * "clear this". It also lets a host tell a cleared field from an untouched one.
 *
 * **Admin access** (feature 175, `specs/175-buyer-input-custom-fields/` R-9). A
 * `read` definition renders as its value with no input; a `hidden` one is not
 * rendered. The bag handed to `save` and `onChange` is projected to the keys of
 * `edit` definitions, so a panel save never overwrites a value it did not let
 * the operator edit — including one an integration wrote after the page loaded:
 * the server's merge keeps every key absent from the patch. This is a panel
 * convenience, not access control; the API accepts every level. A refusal the
 * host reports for a non-`edit` field is shown at the top of the panel with the
 * field's label and level, since there is no input to show it at.
 *
 * **Only the changed keys** (issue #1007). Every host's write merges per key —
 * a key the request leaves out keeps the value it holds when the write commits
 * — but a key the request carries is written as the request has it. So the bag
 * is narrowed further, to the `edit` keys whose value differs from the one the
 * panel loaded (its baseline): an untouched key that another writer changed
 * after the page loaded is not written back stale. A cleared field differs from
 * a stored value, so it is still sent. The standalone panel moves its baseline
 * to what a successful save wrote, so the next save does not send those keys
 * again; under a page Save the session holds the baseline. A key edited back to
 * the loaded value is not sent.
 *
 * **A field marked as a web address** (`specs/223-project-value-and-parties/` FR-045,
 * FR-046). Its value is drawn by {@link WebAddressLink}, the one place a value becomes a link:
 * a `read` value that is an address is a link, and in edit mode the input stays with the
 * **stored** value linked beside it — `storedValues`, for a host that feeds its draft back
 * through `values`, so the link never follows unsaved text. A changed value that is not an address is refused at the
 * field in the reader's language once the input is left, and that sentence takes the place of
 * a host's refusal of the same field; a stored non-address left alone is never refused here,
 * as the server does not refuse it.
 *
 * **Under a page Save** (feature 180, FR-062). With `saveSession` the edited bag lives in the
 * session, so it survives the panel unmounting, counts one change per edited `edit`-level key,
 * and is written by the page's Save through the host's `save` — the panel's own button is not
 * rendered. A refusal of that write shows at its field, as one from `fieldErrors` does.
 */
export function CustomFieldValuesPanel({
  entityType,
  values,
  storedValues,
  save,
  onChange,
  fieldErrors,
  language: languageProp,
  saveSession,
  readOnly = false,
  chrome,
  titleAs,
  definitions,
  fieldIdPrefix = 'cf',
}: CustomFieldValuesPanelProps): ReactNode {
  const t = useTranslation('core');
  // Issue #1808 — with no `language` the labels follow the admin's own language: a host that
  // passed none showed a Polish operator the default label, which may be the field's code.
  const { language: adminLanguage } = useTranslationContext();
  const language = languageProp ?? adminLanguage;
  const [fetchedDefs, setDefs] = useState<CustomFieldDefinitionDto[]>([]);
  const defs = useMemo(() => (definitions ? [...definitions] : fetchedDefs), [definitions, fetchedDefs]);
  const given = definitions !== undefined;
  const [draft, setDraft] = useState<Record<string, unknown>>(values);
  // What the standalone panel compares its draft against (issue #1007): the bag it loaded, then
  // what each successful save wrote. Under a page Save the session holds the baseline instead.
  const [baseline, setBaseline] = useState<Record<string, unknown>>(values);
  // The server's message when it sent one, otherwise the `core` key of the
  // translated fallback — resolved at render (issue #1433).
  const [error, setError] = useState<{ message: string | null; fallbackKey: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // Per-field refusals the host's own `save` answered with (feature 175) — only
  // the ones for a non-`edit` field are shown from here, since an editable
  // field's refusal is the host's to place through `fieldErrors`.
  const [saveRefusals, setSaveRefusals] = useState<Record<string, string>>({});
  // Feature 223 — the web-address fields whose input was left since their last change: a
  // value is judged when the operator is done typing it, not at every keystroke.
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());

  // `readOnly` lowers every `edit` definition to `read`: shown, not editable, never in the bag.
  const levelOf = useCallback(
    (def: CustomFieldDefinitionDto): CustomFieldAdminAccess => {
      const level = accessOf(def);
      return readOnly && level === 'edit' ? 'read' : level;
    },
    [readOnly],
  );
  const editKeys = useMemo(
    () => new Set(defs.filter((d) => levelOf(d) === 'edit').map((d) => d.key)),
    [defs, levelOf],
  );
  // The bag that leaves the panel: the `edit` keys the operator changed from `from`.
  const project = useCallback(
    (bag: Record<string, unknown>, from: Record<string, unknown>): Record<string, unknown> =>
      changedOf(bag, from, editKeys),
    [editKeys],
  );

  // Feature 180 — the page-Save participation. The hook runs in both modes (hooks cannot be
  // conditional); with no session it is handed the inert handle and takes part in nothing.
  const inSession = saveSession !== undefined;
  // `loaded` seeds the session by identity, and a host may pass a fresh object each render.
  const valuesKey = JSON.stringify(values);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `valuesKey` is the bag's identity.
  const loaded = useMemo(() => values, [valuesKey]);
  const handlers = useMemo<SaveParticipantHandlers<Bag>>(
    () => ({
      changeCount: (next, baseline) => [...editKeys].filter((key) => !sameValue(next[key], baseline[key])).length,
      validate: async () => ({ fields: {} }),
      save: async (next, _ctx, from) => {
        if (save) await save(project(next, from));
        return next;
      },
    }),
    [editKeys, project, save],
  );
  const participant = useSaveParticipant<Bag>(
    saveSession ?? INERT_SAVE_SESSION,
    {
      key: 'custom-fields',
      label: t('customFields.title'),
      writable: inSession && save !== undefined && editKeys.size > 0,
      loaded,
    },
    handlers,
  );
  const current: Bag = inSession ? (participant.draft ?? values) : draft;
  const refusals: Readonly<Record<string, string>> = {
    ...(participant.issues?.fields ?? {}),
    ...(fieldErrors ?? {}),
  };

  useEffect(() => {
    // The host read them (issue #2005): nothing to ask for.
    if (given) return undefined;
    let live = true;
    void (async () => {
      try {
        const res = await apiClient.get<{ data: CustomFieldDefinitionDto[] }>(
          `/api/v1/admin/custom-fields/definitions?entityType=${entityType}`,
        );
        if (live) {
          setDefs(res.data);
          // A previous entity type's failure must not outlive the read that
          // succeeded — it is now the thing that decides the empty branch below.
          setError(null);
        }
      } catch (err) {
        if (live) {
          setError({
            message: err instanceof ApiError ? err.envelope.error.message : null,
            fallbackKey: 'customFields.loadFailed',
          });
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [entityType, given]);

  const set = (key: string, value: unknown): void => {
    if (left.has(key)) setLeft((previous) => new Set([...previous].filter((k) => k !== key)));
    const next = { ...current, [key]: value };
    if (inSession) participant.setDraft((previous) => ({ ...previous, [key]: value }));
    else setDraft(next);
    onChange?.(project(next, inSession ? loaded : baseline));
  };

  const onSave = useCallback(async (): Promise<void> => {
    if (!save) return;
    setError(null);
    setSaveRefusals({});
    setSaving(true);
    try {
      const written = project(draft, baseline);
      await save(written);
      setBaseline((previous) => ({ ...previous, ...written }));
    } catch (err) {
      setError({
        message: err instanceof ApiError ? err.envelope.error.message : null,
        fallbackKey: 'customFields.saveFailed',
      });
      if (err instanceof ApiError) setSaveRefusals(refusalsOf(err.envelope.error.details));
    } finally {
      setSaving(false);
    }
  }, [baseline, draft, project, save]);

  const shown = defs.filter((d) => levelOf(d) !== 'hidden');
  const nonEditRefusals = defs.flatMap((d) => {
    const level = levelOf(d);
    if (level === 'edit') return [];
    const message = refusals[d.key] ?? saveRefusals[d.key];
    if (!message) return [];
    return [
      {
        key: d.key,
        text: t('customFields.nonEditableRefusal', {
          label: resolveCustomFieldLabel(d.label, d.labelDefault, language),
          level: t(`customFields.adminAccess.${level}`),
          message,
        }),
      },
    ];
  });

  // Nothing to show for this entity type — but only once the load has
  // answered. With `error` set, the same empty list means the load failed, and
  // the panel owes the operator the message rather than an absence. A type
  // whose every definition is `hidden` renders nothing either (feature 175).
  if (shown.length === 0 && error === null && nonEditRefusals.length === 0) return null;

  return (
    <EditorSection
      title={t('customFields.title')}
      {...(chrome ? { chrome } : {})}
      {...(titleAs ? { as: titleAs } : {})}
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error.message ?? t(error.fallbackKey)}</AlertDescription>
        </Alert>
      )}
      {/* Static (issue #2061): the refusal is announced once, by the host's refusal region or the panel's own save error above. */}
      {nonEditRefusals.map((r) => (
        <Alert key={`refusal-${r.key}`} variant="destructive" live="off">
          <AlertDescription>{r.text}</AlertDescription>
        </Alert>
      ))}
      {shown.map((d) => {
        if (levelOf(d) === 'read') {
          // A term and its definition, as a note's value lines show it (issue #2219): `aria-readonly`
          // is not allowed on plain text, and a value with no input needs no read-only state. The
          // pairing ties the value to its label; no `aria-labelledby`: the value is text, not a control.
          const text = formatReadValue(d, current[d.key], language, t);
          return (
            <dl key={d.id} className="grid gap-1.5">
              <dt className="text-sm font-medium leading-none">{resolveCustomFieldLabel(d.label, d.labelDefault, language)}</dt>
              <dd id={`${fieldIdPrefix}-${d.key}`} className="min-w-0 text-sm">
                {d.webAddress === true ? <WebAddressLink value={current[d.key]} fallback={text} /> : text}
              </dd>
            </dl>
          );
        }
        const stored = (inSession ? loaded : baseline)[d.key];
        const addressRefused =
          d.webAddress === true &&
          (left.has(d.key) || refusals[d.key] !== undefined) &&
          !sameValue(current[d.key], stored) &&
          typeof current[d.key] === 'string' &&
          current[d.key] !== '' &&
          webAddressHref(current[d.key]) === null;
        const fieldError = addressRefused ? t('customFields.webAddress.refused') : refusals[d.key];
        const controlId = `${fieldIdPrefix}-${d.key}`;
        const errorId = `${controlId}-error`;
        const labelId = `${controlId}-label`;
        return (
          // One layout for every field: the label above its control, with a gap.
          <div key={d.id} className="grid gap-1.5">
            <Label id={labelId} htmlFor={d.valueType === 'multiselect' ? undefined : controlId}>
              {resolveCustomFieldLabel(d.label, d.labelDefault, language)}
              {d.required && <span className="text-destructive"> *</span>}
            </Label>
            {renderInput(d, current[d.key], (v) => set(d.key, v), language, fieldIdPrefix, {
              labelId,
              ...(fieldError ? { errorId } : {}),
              ...(d.webAddress === true
                ? { onBlur: (): void => setLeft((previous) => new Set(previous).add(d.key)) }
                : {}),
            })}
            {d.webAddress === true && webAddressHref((storedValues ?? values)[d.key]) !== null ? (
              <p className="min-w-0 text-sm">
                <WebAddressLink value={(storedValues ?? values)[d.key]} />
              </p>
            ) : null}
            {fieldError ? (
              // Not a live region (issue #2061): the host's refusal region, or the panel's own
              // save error, announces the refusal; this is what the field is described by.
              <p id={errorId} className="flex items-start gap-1 text-xs font-medium text-destructive">
                <AlertCircle aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
                <span>{fieldError}</span>
              </p>
            ) : null}
          </div>
        );
      })}
      {save && !inSession && editKeys.size > 0 && (
        <Button size="sm" disabled={saving} onClick={() => void onSave()}>
          {t('customFields.save')}
        </Button>
      )}
    </EditorSection>
  );
}

/**
 * The width of a text, number, date and select control: the row's width up to a
 * cap, the same for all four, so a section mixing them reads as one column.
 */
const controlWidth = 'w-full max-w-md';

/** `edit` for a definition read from a server that predates feature 175. */
function accessOf(def: CustomFieldDefinitionDto): CustomFieldAdminAccess {
  return def.adminAccess ?? 'edit';
}

/**
 * `{ [key]: sentence }` out of a `CUSTOM_FIELD_VALUE_INVALID` envelope's
 * details: the hosts' `{ path, issue }` entries, or `{ field, message }`.
 */
function refusalsOf(details: unknown): Record<string, string> {
  if (!Array.isArray(details)) return {};
  const out: Record<string, string> = {};
  for (const entry of details as unknown[]) {
    if (entry && typeof entry === 'object') {
      const { path, issue, field, message } = entry as Record<string, unknown>;
      const key = typeof path === 'string' ? path : field;
      const sentence = typeof issue === 'string' ? issue : message;
      if (typeof key === 'string' && typeof sentence === 'string') out[key] = sentence;
    }
  }
  return out;
}

/** A `read` field's stored value as text — a dash when there is none. Also a note's value line (issue #2005). */
export function formatReadValue(
  def: CustomFieldDefinitionDto,
  value: unknown,
  language: string,
  t: (key: string) => string,
): string {
  if (value === undefined || value === null || value === '') return '—';
  const optionLabel = (v: unknown): string => {
    const option = def.options.find((o) => o.value === v);
    return option ? resolveCustomFieldLabel(option.label, option.labelDefault, language) : String(v);
  };
  switch (def.valueType) {
    case 'boolean':
      return value === true ? t('customFields.value.yes') : t('customFields.value.no');
    case 'select':
      return optionLabel(value);
    case 'multiselect':
      return Array.isArray(value) && value.length > 0 ? value.map(optionLabel).join(', ') : '—';
    default:
      return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
}

/** How a field's input is wired to its label and to the refusal the host reported for it. */
interface FieldWiring {
  /** The id of the field's `<label>` — names a multiselect's group. */
  readonly labelId: string;
  /** The id of the field's refusal message, while it has one (issue #2061). */
  readonly errorId?: string;
  /** Feature 223 — told when a text input is left. */
  readonly onBlur?: () => void;
}

function renderInput(
  def: CustomFieldDefinitionDto,
  value: unknown,
  onChange: (v: unknown) => void,
  language: string,
  prefix: string,
  wiring: FieldWiring,
): ReactNode {
  // A refused field is marked invalid and described by its message, as `FormField` wires a
  // control (WCAG 3.3.1, 4.1.2), so a host's "focus the first invalid control" reaches it.
  const invalid =
    wiring.errorId === undefined
      ? {}
      : { 'aria-invalid': true as const, 'aria-describedby': wiring.errorId };
  switch (def.valueType) {
    case 'boolean':
      return (
        <input
          id={`${prefix}-${def.key}`}
          {...invalid}
          type="checkbox"
          className="size-4 justify-self-start"
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
      );
    case 'number':
      return (
        <DecimalInput
          id={`${prefix}-${def.key}`}
          {...invalid}
          className={controlWidth}
          value={value === undefined || value === null ? null : String(value)}
          // Text that is no number goes on as it is, for the server to refuse at this field.
          onValueChange={(text, readable) => onChange(text === '' ? null : readable ? Number(text) : text)}
        />
      );
    case 'date':
      return (
        <DateInput
          id={`${prefix}-${def.key}`}
          {...invalid}
          className={controlWidth}
          value={typeof value === 'string' ? value : ''}
          onChange={(next) => onChange(next || null)}
        />
      );
    case 'select':
      return (
        <Select
          id={`${prefix}-${def.key}`}
          {...invalid}
          className={controlWidth}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">—</option>
          {def.options.map((o) => (
            <option key={o.id ?? o.value} value={o.value}>
              {resolveCustomFieldLabel(o.label, o.labelDefault, language)}
            </option>
          ))}
        </Select>
      );
    case 'multiselect': {
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div
          id={`${prefix}-${def.key}`}
          role="group"
          aria-labelledby={wiring.labelId}
          {...(wiring.errorId === undefined ? {} : { 'aria-describedby': wiring.errorId })}
          className="flex flex-wrap gap-2"
        >
          {def.options.map((o) => (
            <label key={o.id ?? o.value} className="flex items-center gap-1 text-sm">
              <input
                type="checkbox"
                {...(wiring.errorId === undefined ? {} : { 'aria-invalid': true as const })}
                checked={selected.includes(o.value)}
                onChange={(e) =>
                  onChange(
                    e.target.checked
                      ? [...selected, o.value]
                      : selected.filter((v) => v !== o.value),
                  )
                }
              />
              {resolveCustomFieldLabel(o.label, o.labelDefault, language)}
            </label>
          ))}
        </div>
      );
    }
    default:
      return (
        <Input
          id={`${prefix}-${def.key}`}
          {...invalid}
          // Feature 223 — an address takes the row's whole width: a long address is not cut at the cap.
          className={def.webAddress === true ? 'w-full' : controlWidth}
          // Feature 223 — an address is typed with the URL keyboard, never capitalised or corrected.
          {...(def.webAddress === true ? { inputMode: 'url' as const, autoCapitalize: 'none', spellCheck: false } : {})}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
          {...(wiring.onBlur ? { onBlur: wiring.onBlur } : {})}
        />
      );
  }
}
