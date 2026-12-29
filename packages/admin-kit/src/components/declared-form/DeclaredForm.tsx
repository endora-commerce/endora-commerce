/**
 * The declared form — the one layout primitive a host renders a declared
 * form's fields through (`specs/193-admin-form-extensions/` FR-004, FR-011,
 * FR-016, FR-044, FR-052, FR-061, FR-062; `contracts/field-slots.md` §2 – §3,
 * `field-rules.md` §4 and §6, D-300.11, D-300.12, D-300.14).
 *
 * A host keeps its own state and its own request. It hands the kit its form
 * declaration, its values and a renderer per field, and gets back:
 *
 * - the **layout**: its fields in the server's order with every effective
 *   override applied — label, help and placeholder (code keys from the
 *   declaring module's bundle, operator text in the reader's language), hidden,
 *   read-only, `visibleWhen`, a replacing control — and the slot fields of
 *   present modules the operator may see, at their anchors, with the operator
 *   layer's slot rows (`forms[].slots`: label, help, hidden, position) applied
 *   (D-300.17);
 * - **client rules** over the server's held set, before the round trip;
 * - a **submission**: `{ core, extensions }`, which the host merges into the
 *   body it already sends — slots fold into the host's one request and take no
 *   part in a save session (FR-016);
 * - an **error mapper** from a refused save onto the fields, slots included,
 *   which also drops the fields of a module switched off while the form was
 *   open and says so.
 *
 * ```tsx
 * const declared = useDeclaredForm({
 *   form: ORGANIZATION_FORMS.edit, fieldSet: ORGANIZATION_FIELD_SET, recordId: id,
 *   values, initialValues: loaded, onChange: (key, value) => setValues((v) => ({ ...v, [key]: value })),
 *   extensions: record.extensions, readOnly: !canManage,
 *   render: {
 *     name:  { label: t('fields.name'), input: (p) => <Input {...p.control} value={…} readOnly={p.readOnly} onChange={…} /> },
 *     taxId: { label: t('fields.taxId'), input: (p) => … },
 *   },
 * });
 * // on save: if (!declared.validate()) return;
 * //          const { core, extensions } = declared.submission();
 * //          try { await save({ ...core, ...(extensions ? { extensions } : {}) }) } catch (e) { if (!declared.applyError(e)) throw e }
 * <DeclaredFormProvider form={ORGANIZATION_FORMS.edit} declared={declared}>
 *   <DeclaredFormNotices />
 *   <EditorSection title={t('sections.identity')}><DeclaredFormSection section="identity" /></EditorSection>
 * </DeclaredFormProvider>
 * ```
 *
 * **Renderers are given once, for the whole form**, not per section: a
 * `position` override may move a key into another section (§5 step 1), and the
 * section it lands in must be able to render it.
 */
import {
  Fragment,
  Suspense,
  createContext,
  lazy,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import {
  RECORD_TAB_HOSTS,
  formLayoutSlotTab,
  isEmptyFieldValue,
  isRecordTabZoneName,
  type AdminComponentFactory,
  type AdminFormDeclaration,
  type EffectiveField,
  type EffectiveText,
  type FieldDeclaration,
  type FieldKeyOf,
  type FieldSetDeclaration,
  type FieldSlotProps,
  type FormLayoutItem,
  type FormLayoutSection,
  type FormLayoutSlot,
  type RecordTabHostDeclaration,
} from '@endora-commerce/contracts';

import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { ApiError } from '../../lib/api-client.js';
import { useAuth } from '../../lib/auth.js';
import { formatDate, formatDateTime } from '../../lib/format.js';
import { useEffectiveForm } from '../../lib/forms/EffectiveFormsProvider.js';
import { mapDeclaredFormError } from '../../lib/forms/errors.js';
import { declaredFormLayout, declaredFormTabs, effectiveTextOf } from '../../lib/forms/layout.js';
import { clientFieldViolations, fieldValueChanged, isEffectivelyRequired } from '../../lib/forms/rules.js';
import { declaredFormSubmission, type DeclaredFormSubmission } from '../../lib/forms/submission.js';
import { useOptionalModulePresence } from '../../lib/module-presence/ModulePresenceProvider.js';
import { isSurfaceVisible, type GatedSurface } from '../../lib/surface-visibility.js';
import { cn } from '../../lib/utils.js';
import { useZoneContribution } from '../../save-session/contribution-context.js';
import { Alert, AlertDescription } from '../../ui/alert.js';
import { FormField, type FormFieldControlProps } from '../../ui/form-field.js';
import {
  useAdminFormContributions,
  type OwnedFieldBehaviour,
  type OwnedFieldContribution,
  type OwnedInputControlContribution,
} from '../../zones/AdminContributionsProvider.js';
import { ZoneErrorBoundary } from '../../zones/ZoneErrorBoundary.js';
import { InlineEdit } from '../inline-edit/InlineEdit.js';
import {
  PLATFORM_CONTROL_COMPONENTS,
  PLATFORM_GROUP_CONTROLS,
  isPlatformControlId,
  type DeclaredControlProps,
} from '../controls/PlatformControl.js';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** What a field's renderer receives. */
export interface DeclaredFieldInputProps {
  readonly fieldKey: string;
  readonly value: unknown;
  /** Applies a present mask, clears the field's error and calls the host's `onChange`. */
  readonly onChange: (next: unknown) => void;
  /** An override, the host's `readOnly`, or a `writePermission` the operator lacks (FR-061). */
  readonly readOnly: boolean;
  /** Core `required`, a tightened `required`, or a `requiredWhen` that holds. */
  readonly required: boolean;
  /** The effective placeholder, when an override set one. */
  readonly placeholder: string | undefined;
  /** The wiring `FormField` puts on its control; spread it onto the input. */
  readonly control: FormFieldControlProps;
  readonly error: string | undefined;
  /** The effective label and help when an override set them — for a `field` renderer that draws its own label. */
  readonly labelOverride: string | undefined;
  readonly helpOverride: string | undefined;
  /** Core values and slot values (`<moduleId>.<key>`), read-only. */
  readonly formValues: Readonly<Record<string, unknown>>;
  /**
   * A `control` override's input, for a `field` renderer to place; `null` when
   * the host's own input applies. A function of the wiring the renderer's own
   * `FormField` hands its control — the id, `aria-describedby`,
   * `aria-invalid` and `aria-required` — so the replacing control is wired as
   * the host's input would be: call it inside that `FormField`'s render
   * function, `(control) => p.overrideControl?.(control) ?? <Input {...control} />`.
   */
  readonly overrideControl: ((control: FormFieldControlProps) => ReactNode) | null;
}

interface RendererCommon {
  /** For a select-like `control` override: the options and their labels (default: the declared values). */
  readonly options?: readonly { readonly value: string; readonly label: string }[];
}

/**
 * How a host renders one of its fields:
 *
 * - `{ label, input }` — the kit wraps `input` in `FormField` with the label,
 *   help, hint, error and required marker (the common case);
 * - `{ field }` — the renderer draws the whole field itself and receives the
 *   effective label and help to apply (the product editor's `EditorField`).
 */
export type DeclaredFieldRenderer = RendererCommon &
  (
    | {
        /** The host's own label, from its own bundle; an override replaces it. */
        readonly label: ReactNode;
        readonly help?: ReactNode;
        readonly hint?: ReactNode;
        /** A composite control with no single labellable element (`FormField`'s `group`). */
        readonly group?: boolean;
        readonly input: (props: DeclaredFieldInputProps) => ReactNode;
      }
    | { readonly field: (props: DeclaredFieldInputProps) => ReactNode }
  );

/** One renderer per key the form shows — a missing one is a type error. */
export type DeclaredFieldRenderers<F> = { readonly [K in FieldKeyOf<F>]: DeclaredFieldRenderer };

/**
 * The options of {@link useDeclaredForm}. On an edit form `initialValues` is
 * required: "changed" is measured against it (D-300.11), and a default taken
 * from the first render would read every field of a record that loads after it
 * as changed.
 */
export type UseDeclaredFormOptions<F extends AdminFormDeclaration> = UseDeclaredFormBaseOptions<F> &
  (F['mode'] extends 'create' ? { readonly initialValues?: Readonly<Record<string, unknown>> } : { readonly initialValues: Readonly<Record<string, unknown>> });

export interface UseDeclaredFormBaseOptions<F extends AdminFormDeclaration> {
  readonly form: F;
  /**
   * The form's field set: its keys' value types, core required-ness, options
   * and `accepts`. Its `ownerModuleId` admits the owner's own `fieldBehaviours`
   * (R-13); a set passed without it admits only the modules the effective form
   * names and each module's own slots.
   */
  readonly fieldSet: Pick<FieldSetDeclaration, 'id' | 'fields'> & { readonly ownerModuleId?: string };
  /** `null` on create. */
  readonly recordId?: string | null;
  /** The host's current core values. */
  readonly values: Readonly<Record<string, unknown>>;
  readonly onChange: (key: FieldKeyOf<F>, value: unknown) => void;
  /**
   * The host read's `extensions` (`?extensions=`): `{ <moduleId>: { <key>: value } }`.
   * On an edit form a slot renders only when its module's key is here (issue
   * #2099); `null` is a read that has not answered, and leaves every slot in,
   * on an edit form read-only and unsubmitted until the read answers.
   */
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>> | null>> | null;
  /** The whole form is read-only for this operator. */
  readonly readOnly?: boolean;
  /**
   * Every slot field is read-only, while the host's own fields follow
   * `readOnly` — for a host whose slot values are written at one level of its
   * record alone (the product editor below Global,
   * `specs/193-admin-form-extensions/` FR-127), or whose read of them has not
   * answered. A read-only slot is never submitted.
   */
  readonly slotsReadOnly?: boolean;
  /**
   * The host's read of the slot values failed (`extensions` still `null`). In
   * inline mode each slot then says it could not be loaded, offers no Edit,
   * and is not loading — never an empty value an Edit could overwrite a
   * stored one with. The host offers to read again.
   */
  readonly extensionsFailed?: boolean;
  readonly render: DeclaredFieldRenderers<F>;
  /**
   * `specs/193-admin-form-extensions/` D-300.59 — how a host with no one Save
   * writes its slot fields. `inline`: each slot field is edited like a fact,
   * in the kit's `InlineEdit` — its value as text in display mode (by `type`,
   * or the contribution's `display`), the slot component on a draft in the
   * editor — and its *Save* calls `save` with that one value
   * (the host sends `{ extensions: { [moduleId]: { [key]: value } } }` and reads
   * the record again). A rejection is the inline error: the sentence the
   * refusal's `details[]` gives the slot, else the rejection's own message, and
   * the draft is kept. Absent, slot values fold into the host's one request
   * ({@link DeclaredFormController.submission}, FR-016).
   */
  readonly slotSave?: {
    readonly mode: 'inline';
    readonly save: (moduleId: string, key: string, value: unknown) => Promise<void>;
  };
}

export interface DeclaredFormController {
  readonly formId: string;
  readonly mode: 'create' | 'edit';
  readonly recordId: string | null;
  /** The modules whose slots the form renders — exactly what the host reads with `?extensions=`. */
  readonly extensionModules: readonly string[];
  /** Field key or slot wire key → message. */
  readonly errors: Readonly<Record<string, string>>;
  /** Discarded-change notices: a slot's module switched off with an unsaved value. */
  readonly notices: readonly string[];
  /** `{ core, extensions }` for the host's request (`field-slots.md` §3). */
  submission(): DeclaredFormSubmission;
  /** Run the client rules; show and return whether the submission passes them. */
  validate(): boolean;
  /**
   * Run the client rules and show them, as {@link validate} does, and return
   * what they found, field key or slot wire key → message — for a host that
   * reports them through its save session (`SavePart.validate`'s `fields`),
   * whose summary names them and focuses the first. Empty when the form passes.
   */
  check(): Readonly<Record<string, string>>;
  /** Map a refused save onto the fields. `false` when the error is not one the form can place. */
  applyError(error: unknown): boolean;
  clearErrors(): void;
  /** Clears the errors of these field keys or slot wire keys only — a host that wrote them itself. */
  clearErrorsOf(keys: readonly string[]): void;
  /**
   * Drops every staged slot value and its error, so the slots show the host
   * read's values again — the host's Discard, or a context switch whose guard
   * the operator answered with Discard.
   */
  discardSlots(): void;
  /**
   * The contributed record tab a key lives on (`specs/197-universal-record-tabs/`
   * FR-052, `contracts/record-tab-participation.md` P4), or `null` for a core
   * key, a slot in a section and a key the form does not have. Takes a slot's
   * wire key `<moduleId>.<key>` or a refusal detail's path
   * `extensions.<moduleId>.<key>…`. A host's handler for a refused save
   * (`FIELD_RULE_VIOLATION`, `FIELD_SLOT_INPUT_INVALID`, `FIELD_WRITE_FORBIDDEN`)
   * selects the tab of the first detail's path before focusing the field.
   */
  tabOfKey(key: string): string | null;
  /** @internal — read by `DeclaredFormSection`. */
  readonly sections: readonly FormLayoutSection[];
  /** @internal — read by `ContributedTabFields`: each contributed tab's slot fields, laid out. */
  readonly tabs: ReadonlyMap<string, readonly FormLayoutItem[]>;
  /** @internal */
  renderItem(kind: 'field' | 'slot', key: string): ReactNode;
}

// ---------------------------------------------------------------------------
// Lazy factories: one component and one module per factory, for the page's life
// ---------------------------------------------------------------------------

type AnyComponent = ComponentType<Record<string, unknown>>;
const lazyComponents = new WeakMap<AdminComponentFactory, AnyComponent>();

function lazyComponentOf(load: AdminComponentFactory): AnyComponent {
  const known = lazyComponents.get(load);
  if (known !== undefined) return known;
  // `{ default: unknown }` by construction (see `AdminComponentFactory`): the
  // contribution's type was held at its declaration, as a zone's is.
  const built = lazy(async () => ({ default: (await load()).default as AnyComponent }));
  lazyComponents.set(load, built);
  return built;
}

/** A behaviour module's default export (`field-rules.md` §4). */
interface FieldBehaviourModule {
  readonly mask?: (raw: string) => string;
  readonly derive?: { readonly from: readonly string[]; readonly compute: (values: Readonly<Record<string, unknown>>) => unknown };
}

const loadedBehaviours = new WeakMap<AdminComponentFactory, FieldBehaviourModule>();
const loadingBehaviours = new WeakMap<AdminComponentFactory, Promise<FieldBehaviourModule>>();

function loadBehaviour(load: AdminComponentFactory): Promise<FieldBehaviourModule> {
  const pending = loadingBehaviours.get(load);
  if (pending !== undefined) return pending;
  const promise = load().then(
    (module) => {
      const behaviour = (module.default ?? {}) as FieldBehaviourModule;
      loadedBehaviours.set(load, behaviour);
      return behaviour;
    },
    (err: unknown) => {
      // A chunk that failed to load (a deploy in between, a dropped request) is
      // asked for again on the next mount, not remembered as failed for the page's life.
      loadingBehaviours.delete(load);
      throw err;
    },
  );
  loadingBehaviours.set(load, promise);
  return promise;
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

const NO_MODULE_PRESENT = (): boolean => false;
const NOTHING_TO_REFRESH = (): Promise<void> => Promise.resolve();

const own = (values: Readonly<Record<string, unknown>> | null | undefined, key: string): unknown =>
  values != null && Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined;

/** A module's slice may be `null` (contracts' `ExtensionAttributesSchema` is object-or-null, D-300.24). */
function flattenExtensions(
  extensions: Readonly<Record<string, Readonly<Record<string, unknown>> | null>> | null | undefined,
): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  for (const [moduleId, slice] of Object.entries(extensions ?? {})) {
    if (slice === null || typeof slice !== 'object') continue;
    for (const [key, value] of Object.entries(slice)) flat[`${moduleId}.${key}`] = value;
  }
  return flat;
}

const wireOf = (slot: OwnedFieldContribution): string => `${slot.module}.${slot.key}`;

/**
 * The field a behaviour targets on this field set, or `null`. A dotted target
 * is a slot, and a slot only of the behaviour's own module (`field-rules.md`
 * §4). A member of a family the set declares (`attributeValues.color`) is not
 * placed here: the host renders the whole family as one item, so the kit
 * holds no member value to mask or derive. Family members are the product
 * editor's attributes work package's (WP-P7, FR-123), which validates them
 * against live data; until then such a behaviour is ignored, and its chunk is
 * never loaded.
 */
function behaviourTarget(behaviour: OwnedFieldBehaviour, fieldSet: Pick<FieldSetDeclaration, 'id' | 'fields'>): string | null {
  const prefix = `${fieldSet.id}.`;
  if (!behaviour.target.startsWith(prefix)) return null;
  const key = behaviour.target.slice(prefix.length);
  const dot = key.indexOf('.');
  if (dot === -1) return key;
  const head = key.slice(0, dot);
  if (fieldSet.fields.some((field) => field.key === `${head}.*`)) return null;
  return head === behaviour.module ? key : null;
}

/**
 * Whether the kit applies a behaviour (issue #2098): the target on this field
 * set, or `null` when it is not one the kit places (another set, a family
 * member), or why it is refused. Trust first (R-13): a module on its own slot
 * field, the field set's owner, or a module the server admits to the form
 * (`behaviourModules`: the deployment's modules and the packages granted the
 * set, while present). Then the invitation (`field-rules.md` §4): but on an
 * own slot, the target must accept `behaviour`. `check:admin-forms` and
 * `endora generate` refuse the same behaviours at build time.
 */
function behaviourVerdict(
  behaviour: OwnedFieldBehaviour,
  fieldSet: Pick<FieldSetDeclaration, 'id' | 'fields'> & { readonly ownerModuleId?: string },
  behaviourModules: readonly string[],
): { readonly target: string } | { readonly refused: string } | null {
  const target = behaviourTarget(behaviour, fieldSet);
  if (target === null) return null;
  // A dotted target here is the module's own slot, which always accepts it.
  if (target.includes('.')) return { target };
  if (behaviour.module !== fieldSet.ownerModuleId && !behaviourModules.includes(behaviour.module)) {
    return {
      refused: `'${behaviour.module}' is neither the owner of field set '${fieldSet.id}' nor a module the form admits to contribute behaviours to it (R-13)`,
    };
  }
  const field = fieldSet.fields.find((candidate) => candidate.key === target);
  if (field === undefined || !(field.accepts as readonly string[]).includes('behaviour')) {
    return { refused: `'${fieldSet.id}.${target}' does not accept 'behaviour' (field-rules.md §4)` };
  }
  return { target };
}

export function useDeclaredForm<F extends AdminFormDeclaration>(options: UseDeclaredFormOptions<F>): DeclaredFormController {
  const { form, fieldSet } = options;
  const mode = form.mode;
  const { form: effective, status: effectiveStatus } = useEffectiveForm(form.id);
  const contributions = useAdminFormContributions();
  const { hasPermission } = useAuth();
  // Without a presence provider no module is present: no slot, no module
  // control, no behaviour — the declaration alone, as with no effective forms
  // (`EffectiveFormsProvider`'s header). A host screen renders either way.
  const presence = useOptionalModulePresence();
  const isPresent = presence?.isPresent ?? NO_MODULE_PRESENT;
  const refreshPresence = presence?.refresh ?? NOTHING_TO_REFRESH;
  const isVisible = (surface: GatedSurface): boolean => isSurfaceVisible(surface, { hasPermission, isModulePresent: isPresent });
  const { t, language } = useTranslationContext();

  const firstValues = useRef(options.values);
  const initialValues = options.initialValues ?? firstValues.current;

  // Slot values: the host read's, then what the operator staged. A new read
  // (by content, so an inline `{}` does not reset anything) replaces the staged.
  const extensionsKey = JSON.stringify(options.extensions ?? null);
  const loadedSlots = useMemo(() => flattenExtensions(options.extensions), [extensionsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [staged, setStaged] = useState<Readonly<Record<string, unknown>>>({});
  const stagedFor = useRef(extensionsKey);
  if (stagedFor.current !== extensionsKey) {
    stagedFor.current = extensionsKey;
    if (Object.keys(staged).length > 0) setStaged({});
  }
  const slotValues = useMemo(() => ({ ...loadedSlots, ...staged }), [loadedSlots, staged]);

  const [dropped, setDropped] = useState<ReadonlySet<string>>(() => new Set());
  // D-300.59 — inline slot fields whose save found their module gone
  // (`COMMAND_EXTENSION_UNCLAIMED`): their place keeps the module-off notice.
  const [discarded, setDiscarded] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const touched = useRef(new Set<string>());

  // --- slots -----------------------------------------------------------------
  const formSlots = contributions.fields.filter(
    (slot) => slot.fieldSet === fieldSet.id && (slot.forms === undefined || slot.forms.includes(form.id)),
  );
  // Presence and permission decided before any chunk is loaded (as `useAdminZone`).
  // These are the slots the host reads with `?extensions=`.
  const requested = formSlots.filter(
    (slot) =>
      discarded.has(wireOf(slot)) ||
      (!dropped.has(slot.module) &&
        isVisible({ module: slot.module, ...(slot.requiredPermission === undefined ? {} : { requiredPermission: slot.requiredPermission }) })),
  );
  const extensionModules = [...new Set(requested.map((slot) => slot.module))].sort();
  // Issue #2099 — on an edit form a slot renders only when the host read served
  // its module's key, as an object or `null`. An absent key means the platform
  // did not serve it: off, not opted into `adminReads`, or guarded by an
  // `adminReads` `readPermission` the operator lacks. The slot could then only
  // show an empty value whose save would overwrite the stored one, so it is
  // neither rendered nor submitted. Until the read answers (`extensions` not an
  // object: the first read, or a failed re-read), the slot still renders, so the
  // loading and error layouts do not jump, but read-only and never submitted
  // (`slotReadOnly`): its value is not known, and a save would overwrite the
  // stored one. The inline mode shows it loading. The contribution's own
  // `readPermission` is deprecated and not read.
  const served = (moduleId: string): boolean =>
    mode === 'create' || options.extensions == null || Object.prototype.hasOwnProperty.call(options.extensions, moduleId);
  const slots = requested.filter((slot) => discarded.has(wireOf(slot)) || served(slot.module));
  const slotByWire = new Map(slots.map((slot) => [wireOf(slot), slot]));

  // --- behaviours (masks and derivations; UI only) ----------------------------
  // Judged before any chunk is loaded (#2098): a refused behaviour is never
  // fetched. With no effective form nothing is admitted, so only the owner's
  // and own-slot behaviours apply — fail closed.
  const admittedModules = effective?.behaviourModules ?? [];
  const judged = contributions.fieldBehaviours
    .filter((behaviour) => isPresent(behaviour.module) && (behaviour.forms === undefined || behaviour.forms.includes(form.id)))
    .map((behaviour) => ({ behaviour, verdict: behaviourVerdict(behaviour, fieldSet, admittedModules) }));
  const behaviours = judged.flatMap(({ behaviour, verdict }) => (verdict !== null && 'target' in verdict ? [{ ...behaviour, key: verdict.target }] : []));
  const refusedBehaviours = judged.flatMap(({ behaviour, verdict }) =>
    verdict !== null && 'refused' in verdict ? [{ id: `${behaviour.module}:${behaviour.target}`, reason: verdict.refused }] : [],
  );
  const warnedBehaviours = useRef(new Set<string>());
  // Warned once the effective forms have answered: until then a module the
  // server will admit reads as refused, and the warning would be a false alarm.
  const effectiveSettled = effectiveStatus === 'ready' || effectiveStatus === 'error';
  const refusedBehaviourKey = effectiveSettled ? refusedBehaviours.map((refusal) => refusal.id).join('|') : '';
  useEffect(() => {
    if (!import.meta.env.DEV || !effectiveSettled) return;
    for (const refusal of refusedBehaviours) {
      if (warnedBehaviours.current.has(refusal.id)) continue;
      warnedBehaviours.current.add(refusal.id);
      console.warn(`[declared-form] ignored the behaviour '${refusal.id}' on '${form.id}': ${refusal.reason}.`);
    }
  }, [refusedBehaviourKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [, setBehaviourTick] = useState(0);
  const behaviourKey = behaviours.map((behaviour) => `${behaviour.module}:${behaviour.target}`).join('|');
  useEffect(() => {
    let cancelled = false;
    for (const behaviour of behaviours) {
      if (loadedBehaviours.has(behaviour.behaviour)) continue;
      void loadBehaviour(behaviour.behaviour).then(
        () => {
          if (!cancelled) setBehaviourTick((n) => n + 1);
        },
        (err: unknown) => {
          if (import.meta.env.DEV) console.warn(`[declared-form] '${behaviour.module}' behaviour for '${behaviour.target}' failed to load`, err);
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [behaviourKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const behavioursOf = new Map<string, FieldBehaviourModule[]>();
  for (const behaviour of behaviours) {
    const loaded = loadedBehaviours.get(behaviour.behaviour);
    if (loaded === undefined) continue;
    behavioursOf.set(behaviour.key, [...(behavioursOf.get(behaviour.key) ?? []), loaded]);
  }
  const derivedKeys = new Set([...behavioursOf].filter(([, modules]) => modules.some((m) => m.derive !== undefined)).map(([key]) => key));

  // --- layout -------------------------------------------------------------------
  const conditionValues = useMemo(() => ({ ...options.values, ...slotValues }), [options.values, slotValues]);
  const initialConditionValues = useMemo(() => ({ ...initialValues, ...loadedSlots }), [initialValues, loadedSlots]);
  const layoutSlots = slots.map(
    (slot): FormLayoutSlot => ({
      moduleId: slot.module,
      key: slot.key,
      anchor: slot.anchor,
      weight: slot.weight,
      ...(slot.visibleWhen === undefined ? {} : { visibleWhen: slot.visibleWhen }),
    }),
  );
  const sections = declaredFormLayout({ form, effective, slots: layoutSlots, values: conditionValues });
  // Spec 197 FR-050: the slots anchored to a contributed tab, laid out per tab. They are rendered
  // when their tab's panel is open, and submitted like any other: a value staged on a tab the
  // operator then left still rides in the host's request (FR-051).
  const tabs = declaredFormTabs({ effective, slots: layoutSlots, values: conditionValues });
  const rendered = new Set([
    ...sections.flatMap((section) => section.items.map((item) => item.key)),
    ...[...tabs.values()].flatMap((items) => items.map((item) => item.key)),
  ]);
  const coreKeys = form.sections.flatMap((section) => [...section.keys] as string[]);

  const effectiveOf = new Map((effective?.fields ?? []).map((field) => [field.key, field]));
  const declOf = new Map(fieldSet.fields.map((field) => [field.key as string, field as FieldDeclaration]));
  const writePermissionOf = (key: string): string | undefined => effectiveOf.get(key)?.writePermission ?? declOf.get(key)?.writePermission;
  const coreReadOnly = (key: string): boolean => {
    const permission = writePermissionOf(key);
    return options.readOnly === true || effectiveOf.get(key)?.readOnly === true || (permission !== undefined && !hasPermission(permission));
  };
  // Issue #2099 — a slot's write permission is the one the server enforces: its
  // module's `fieldSlotHook({ writePermissions })` code, served as
  // `slotPermissions`. Never the contribution's deprecated `writePermission`,
  // which nothing enforces: a field greyed out by it would be form-only access
  // control, refused here while the API accepts the write.
  const slotWritePermissionOf = new Map((effective?.slotPermissions ?? []).map((entry) => [entry.key, entry.writePermission]));
  // An edit form whose read has not answered (`extensions` null) holds its slots
  // too: their values are not known yet (#2125 review).
  const slotsUnread = mode === 'edit' && options.extensions == null;
  const slotReadOnly = (slot: OwnedFieldContribution): boolean => {
    const permission = slotWritePermissionOf.get(wireOf(slot));
    return options.readOnly === true || options.slotsReadOnly === true || slotsUnread || (permission !== undefined && !hasPermission(permission));
  };

  // --- writes ---------------------------------------------------------------------
  const masked = (key: string, next: unknown): unknown => {
    if (typeof next !== 'string') return next;
    let value = next;
    for (const behaviour of behavioursOf.get(key) ?? []) if (behaviour.mask !== undefined) value = behaviour.mask(value);
    return value;
  };
  const clearError = (key: string): void => {
    if (errors[key] !== undefined) {
      setErrors((current) => {
        const rest = { ...current };
        delete rest[key];
        return rest;
      });
    }
  };
  // D-300.18: what the form shows is what it submits. An operator change to a
  // field the form renders read-only is dropped — a host input that forgot to
  // honour `readOnly` cannot slip one in. The form's own writes (a derivation,
  // a `default`) still go through.
  const refusedOnce = useRef(new Set<string>());
  const refuseOperatorWrite = (key: string): void => {
    if (!import.meta.env.DEV || refusedOnce.current.has(key)) return;
    refusedOnce.current.add(key);
    console.warn(`[declared-form] dropped an operator change to read-only '${key}' on '${form.id}'; its input should honour readOnly.`);
  };
  const setCore = (key: string, next: unknown, by: 'operator' | 'form'): void => {
    if (by === 'operator') {
      if (coreReadOnly(key)) return refuseOperatorWrite(key);
      touched.current.add(key);
    }
    clearError(key);
    options.onChange(key as FieldKeyOf<F>, by === 'operator' ? masked(key, next) : next);
  };
  const setSlot = (wire: string, next: unknown, by: 'operator' | 'form'): void => {
    if (by === 'operator') {
      const slot = formSlots.find((candidate) => wireOf(candidate) === wire);
      if (slot === undefined || slotReadOnly(slot)) return refuseOperatorWrite(wire);
      touched.current.add(wire);
    }
    clearError(wire);
    const value = by === 'operator' ? masked(wire, next) : next;
    setStaged((current) => ({ ...current, [wire]: value }));
  };

  // Derivations pre-fill a target while the operator has not edited it in this
  // session. On an edit form (D-300.20) a derivation writes only while one of
  // its `from` fields differs from its loaded value; when every one is back,
  // the target returns to its loaded value — so opening a record, or editing a
  // source and undoing it, never rewrites what it stored. The server never runs them.
  const derivationKey = JSON.stringify(conditionValues) + behaviourKey + String(derivedKeys.size);
  useEffect(() => {
    for (const [target, modules] of behavioursOf) {
      for (const behaviour of modules) {
        if (behaviour.derive === undefined || touched.current.has(target)) continue;
        const isSlot = slotByWire.has(target);
        if (!isSlot && !declOf.has(target)) continue;
        const current = isSlot ? own(slotValues, target) : own(options.values, target);
        const sourceChanged = behaviour.derive.from.some((key) => fieldValueChanged(own(initialConditionValues, key), own(conditionValues, key)));
        let next: unknown;
        if (mode === 'edit' && !sourceChanged) {
          next = own(initialConditionValues, target);
        } else {
          next = behaviour.derive.compute(conditionValues);
        }
        if (!fieldValueChanged(current, next)) continue;
        if (isSlot) setSlot(target, next, 'form');
        else setCore(target, next, 'form');
      }
    }
  }, [derivationKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // A `default` override fills an empty field of a create form, once.
  const defaulted = useRef(new Set<string>());
  useEffect(() => {
    if (mode !== 'create') return;
    for (const field of effective?.fields ?? []) {
      if (field.default === undefined || defaulted.current.has(field.key) || touched.current.has(field.key)) continue;
      defaulted.current.add(field.key);
      if (isEmptyFieldValue(own(options.values, field.key))) setCore(field.key, field.default, 'form');
    }
  }, [effective]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- text -------------------------------------------------------------------------
  // Never another language's text (FR-092): without the reader's, the host's own.
  const textOf = (text: EffectiveText | undefined): string | undefined => effectiveTextOf(text, t, language);
  // D-300.17: an operator row on a slot key replaces its label and help in the
  // reader's language; without it, the contribution's own from its bundle.
  const slotOverrideOf = (slot: OwnedFieldContribution) => effective?.slots?.find((row) => row.key === wireOf(slot));
  const slotLabel = (slot: OwnedFieldContribution): string => textOf(slotOverrideOf(slot)?.label) ?? t(slot.module, slot.labelKey);
  const slotHelp = (slot: OwnedFieldContribution): string | undefined =>
    textOf(slotOverrideOf(slot)?.help) ?? (slot.helpKey === undefined ? undefined : t(slot.module, slot.helpKey));

  // --- the submission, the rules, the errors ------------------------------------
  const submission = (): DeclaredFormSubmission =>
    declaredFormSubmission({
      mode,
      keys: coreKeys,
      state: (key) => ({ hidden: !rendered.has(key), readOnly: coreReadOnly(key), derived: derivedKeys.has(key) }),
      values: options.values,
      initialValues,
      slots: formSlots.map((slot) => ({
        moduleId: slot.module,
        key: slot.key,
        submittable: slotByWire.has(wireOf(slot)) && rendered.has(wireOf(slot)) && !slotReadOnly(slot),
      })),
      slotValues,
      initialSlotValues: loadedSlots,
    });

  const submittedKeys = (): string[] => {
    const core = submission().core;
    return coreKeys.filter((key) => Object.prototype.hasOwnProperty.call(core, key) || (rendered.has(key) && !coreReadOnly(key)));
  };

  const check = (): Readonly<Record<string, string>> => {
    const violations = clientFieldViolations({
      mode,
      fieldSet,
      fields: effective?.fields ?? [],
      keys: submittedKeys(),
      values: conditionValues,
      initialValues: initialConditionValues,
    });
    const next: Record<string, string> = {};
    for (const violation of violations) {
      const params = violation.params?.limit !== undefined ? { limit: violation.params.limit } : violation.params?.format !== undefined ? { format: violation.params.format } : undefined;
      next[violation.path] ??=
        violation.messageKey !== undefined && violation.messageModule !== undefined
          ? t(violation.messageModule, violation.messageKey, params)
          : t('_lifecycle', `fieldRules.${violation.code}`, params);
    }
    setErrors(next);
    return next;
  };
  const validate = (): boolean => Object.keys(check()).length === 0;

  const applyError = (error: unknown): boolean => {
    const mapped = mapDeclaredFormError(error, [...coreKeys, ...formSlots.map(wireOf)]);
    if (mapped === null) return false;
    if (mapped.unclaimedModules.length > 0) {
      setDropped((current) => new Set([...current, ...mapped.unclaimedModules]));
      void refreshPresence();
    }
    // Issue #2204 — a field the operator may not write renders read-only (spec 193 US10
    // scenario 3), so a `403 FIELD_WRITE_FORBIDDEN` on a shown field means the permissions changed
    // while the form was open: the field says so, and that a reload shows what may be changed now.
    // An admin form is never submitted by an API key, the other reason the platform refuses with.
    const fields =
      mapped.code === 'FIELD_WRITE_FORBIDDEN'
        ? Object.fromEntries(Object.keys(mapped.fields).map((key) => [key, t('core', 'declaredForm.error.permissionChanged')]))
        : mapped.fields;
    setErrors(fields);
    return Object.keys(fields).length > 0 || mapped.unclaimedModules.length > 0;
  };

  // A slot whose module left — switched off, or refused as unclaimed — with a
  // value the operator staged: its change is discarded, and the form says so
  // with the save session's own sentence.
  const moduleOffNotice = (slot: OwnedFieldContribution): string => t('core', 'saveSession.notice.moduleOff', { label: slotLabel(slot) });
  const notices = [
    ...formSlots
      .filter((slot) => (dropped.has(slot.module) || !isPresent(slot.module)) && Object.prototype.hasOwnProperty.call(staged, wireOf(slot)))
      .filter((slot) => fieldValueChanged(own(loadedSlots, wireOf(slot)), own(staged, wireOf(slot)))),
    // An inline save that found its module gone: its change was discarded too.
    ...formSlots.filter((slot) => discarded.has(wireOf(slot))),
  ].map(moduleOffNotice);

  /**
   * D-300.59, `field-slots.md` §3.1 — an inline slot save's refusal as the
   * sentence its editor shows: the kit's permission-changed sentence for a
   * forbidden write; every `details[]` entry of the slot's module, in
   * order — a cross-key entry on another key included — on the field that was
   * saved; otherwise the rejection itself (a host's 409 sentence). A save that
   * finds its module gone leaves the module-off notice in the field's place.
   */
  const inlineSave = (slot: OwnedFieldContribution) => async (next: unknown): Promise<void> => {
    try {
      await options.slotSave!.save(slot.module, slot.key, next);
    } catch (failure) {
      const envelope = failure instanceof ApiError ? (failure.envelope.error as { code?: string; details?: unknown }) : null;
      if (envelope?.code === 'COMMAND_EXTENSION_UNCLAIMED') {
        setDiscarded((current) => new Set([...current, wireOf(slot)]));
        setDropped((current) => new Set([...current, slot.module]));
        void refreshPresence();
        throw failure;
      }
      const details = Array.isArray(envelope?.details) ? (envelope.details as Array<Record<string, unknown>>) : [];
      if (envelope?.code === 'FIELD_WRITE_FORBIDDEN') {
        throw new Error(t('core', 'declaredForm.error.permissionChanged'));
      }
      const prefix = `extensions.${slot.module}`;
      const sentences = details
        .filter((entry) => typeof entry['path'] === 'string' && (entry['path'] === prefix || (entry['path'] as string).startsWith(`${prefix}.`)))
        .map((entry) => (typeof entry['message'] === 'string' ? entry['message'] : typeof entry['issue'] === 'string' ? entry['issue'] : null))
        .filter((sentence): sentence is string => sentence !== null && sentence !== '');
      if (sentences.length > 0) throw new Error(sentences.join(' '));
      throw failure;
    }
  };

  // --- rendering ------------------------------------------------------------------
  const controlFor = (field: EffectiveField | undefined): { readonly id: string; readonly component: AnyComponent | ComponentType<DeclaredControlProps>; readonly module: string | null } | null => {
    const id = field?.control ?? null;
    if (id === null) return null;
    if (isPlatformControlId(id)) return { id, component: PLATFORM_CONTROL_COMPONENTS[id], module: null };
    // A module's control renders only while its module is present; otherwise
    // the field falls back to the host's own input (`input-controls.md` §3).
    const owned: OwnedInputControlContribution | undefined = contributions.controls.find((control) => control.id === id && isPresent(control.module));
    return owned === undefined ? null : { id, component: lazyComponentOf(owned.component), module: owned.module };
  };

  const renderItem = (kind: 'field' | 'slot', key: string): ReactNode => {
    if (kind === 'slot') {
      const slot = slotByWire.get(key);
      if (slot === undefined) return null;
      if (discarded.has(key)) return <DiscardedSlotNotice text={moduleOffNotice(slot)} />;
      return (
        <DeclaredSlotField
          formId={form.id}
          mode={mode}
          recordId={options.recordId ?? null}
          slot={slot}
          label={slotLabel(slot)}
          help={slotHelp(slot)}
          value={own(slotValues, key)}
          readOnly={slotReadOnly(slot)}
          error={errors[key]}
          formValues={options.values}
          onChange={(next) => setSlot(key, next, 'operator')}
          {...(options.slotSave === undefined
            ? {}
            : // `extensions` not read yet (`null`): the slot is loading, and offers no Edit.
              {
                inline: {
                  save: inlineSave(slot),
                  language,
                  loading: options.extensions == null && options.extensionsFailed !== true,
                  failed: options.extensions == null && options.extensionsFailed === true,
                },
              })}
        />
      );
    }
    const renderer = (options.render as Readonly<Record<string, DeclaredFieldRenderer | undefined>>)[key];
    if (renderer === undefined) {
      if (import.meta.env.DEV) console.warn(`[declared-form] no renderer for '${key}' on '${form.id}'`);
      return null;
    }
    const field = effectiveOf.get(key);
    const decl = declOf.get(key);
    const narrowed = field?.validation?.options;
    const fieldOptions = (renderer.options ?? (decl?.options ?? []).map((value) => ({ value, label: value }))).filter(
      (option) => narrowed === undefined || narrowed.includes(option.value),
    );
    return (
      <DeclaredCoreField
        fieldKey={key}
        renderer={renderer}
        labelOverride={textOf(field?.label)}
        helpOverride={textOf(field?.help)}
        placeholder={textOf(field?.placeholder)}
        required={decl?.required === true || isEffectivelyRequired(field, conditionValues)}
        readOnly={coreReadOnly(key)}
        error={errors[key]}
        value={own(options.values, key)}
        formValues={conditionValues}
        options={fieldOptions}
        control={controlFor(field)}
        onChange={(next) => setCore(key, next, 'operator')}
      />
    );
  };

  return {
    formId: form.id,
    mode,
    recordId: options.recordId ?? null,
    extensionModules,
    errors,
    notices,
    submission,
    validate,
    check,
    applyError,
    clearErrors: () => setErrors({}),
    clearErrorsOf: (keys: readonly string[]) => {
      const drop = new Set(keys);
      setErrors((current) => (Object.keys(current).some((key) => drop.has(key)) ? Object.fromEntries(Object.entries(current).filter(([key]) => !drop.has(key))) : current));
    },
    discardSlots: () => {
      setStaged({});
      const wires = new Set(formSlots.map(wireOf));
      for (const wire of wires) touched.current.delete(wire);
      setErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !wires.has(key))));
    },
    tabOfKey: (key: string): string | null => {
      let wire = key;
      if (key.startsWith('extensions.')) {
        const [, moduleId, local] = key.split('.');
        if (moduleId === undefined || local === undefined) return null;
        wire = `${moduleId}.${local}`;
      }
      return formLayoutSlotTab(
        wire,
        formSlots.map((slot): FormLayoutSlot => ({ moduleId: slot.module, key: slot.key, anchor: slot.anchor, weight: slot.weight })),
      );
    },
    sections,
    tabs,
    renderItem,
  };
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

interface DeclaredCoreFieldProps {
  readonly fieldKey: string;
  readonly renderer: DeclaredFieldRenderer;
  readonly labelOverride: string | undefined;
  readonly helpOverride: string | undefined;
  readonly placeholder: string | undefined;
  readonly required: boolean;
  readonly readOnly: boolean;
  readonly error: string | undefined;
  readonly value: unknown;
  readonly formValues: Readonly<Record<string, unknown>>;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly control: { readonly id: string; readonly component: ComponentType<DeclaredControlProps> | AnyComponent; readonly module: string | null } | null;
  readonly onChange: (next: unknown) => void;
}

function DeclaredCoreField(props: DeclaredCoreFieldProps): ReactNode {
  const bareId = useId();
  const labelTextId = `${bareId}-label-text`;
  const { renderer } = props;
  // Text for a control that wants a string; the controls that need a name of
  // their own take `labelledBy`, which also holds for a label that is not text.
  const accessibleName = props.labelOverride ?? ('label' in renderer && typeof renderer.label === 'string' ? renderer.label : props.fieldKey);

  const overrideControl = (control: FormFieldControlProps): ReactNode => {
    if (props.control === null) return null;
    const Component = props.control.component as ComponentType<DeclaredControlProps>;
    const element = (
      <Component
        value={props.value}
        onChange={props.onChange}
        control={control}
        readOnly={props.readOnly}
        label={accessibleName}
        labelledBy={'label' in renderer ? labelTextId : undefined}
        placeholder={props.placeholder}
        options={props.options}
      />
    );
    if (props.control.module === null) return element;
    return (
      <ZoneErrorBoundary module={props.control.module} zone={`control:${props.control.id}`}>
        <Suspense fallback={null}>{element}</Suspense>
      </ZoneErrorBoundary>
    );
  };

  const inputProps = (control: FormFieldControlProps): DeclaredFieldInputProps => ({
    fieldKey: props.fieldKey,
    value: props.value,
    onChange: props.onChange,
    readOnly: props.readOnly,
    required: props.required,
    placeholder: props.placeholder,
    control,
    error: props.error,
    labelOverride: props.labelOverride,
    helpOverride: props.helpOverride,
    formValues: props.formValues,
    overrideControl: props.control === null ? null : overrideControl,
  });

  if ('field' in renderer) return renderer.field(inputProps({ id: `${bareId}-control` }));

  const group = renderer.group === true || (props.control !== null && isPlatformControlId(props.control.id) && PLATFORM_GROUP_CONTROLS.has(props.control.id));
  return (
    <FormField
      label={<span id={labelTextId}>{props.labelOverride ?? renderer.label}</span>}
      help={props.helpOverride ?? renderer.help}
      {...(renderer.hint === undefined ? {} : { hint: renderer.hint })}
      error={props.error}
      required={props.required}
      group={group}
    >
      {(control) => overrideControl(control) ?? renderer.input(inputProps(control))}
    </FormField>
  );
}

interface DeclaredSlotFieldProps {
  readonly formId: string;
  readonly mode: 'create' | 'edit';
  readonly recordId: string | null;
  readonly slot: OwnedFieldContribution;
  readonly label: string;
  readonly help: string | undefined;
  readonly value: unknown;
  readonly readOnly: boolean;
  readonly error: string | undefined;
  readonly formValues: Readonly<Record<string, unknown>>;
  readonly onChange: (next: unknown) => void;
  /** `slotSave: { mode: 'inline' }` — the field is edited like a fact (D-300.59). */
  readonly inline?: {
    readonly save: (next: unknown) => Promise<void>;
    /** The reader's language, for the display's numbers and dates. */
    readonly language: string;
    /** The host has not read the slot values yet. */
    readonly loading: boolean;
    /** The host's read of the slot values failed. */
    readonly failed: boolean;
  };
}

/**
 * `field-slots.md` §3.1 — a slot value in display mode, by the contribution's
 * `type`; `null` for an empty one, which the field says as "not set". A
 * composite without a `display` component is said as `key: value` pairs.
 */
function slotDisplayText(type: string, value: unknown, language: string, yesNo: (value: boolean) => string): string | null {
  if (isEmptyFieldValue(value)) return null;
  if (Array.isArray(value)) {
    return value
      .map((entry) => slotDisplayText(type.replace(/\[\]$/u, ''), entry, language, yesNo))
      .filter((entry): entry is string => entry !== null)
      .join(', ');
  }
  switch (type) {
    case 'integer':
    case 'decimal': {
      const number = typeof value === 'number' ? value : Number(value);
      return Number.isFinite(number) ? new Intl.NumberFormat(language).format(number) : String(value);
    }
    case 'boolean':
      return yesNo(value === true);
    case 'date':
      return formatDate(String(value), language);
    case 'datetime':
      return formatDateTime(String(value), language);
    default:
      if (value !== null && typeof value === 'object') {
        return Object.entries(value as Record<string, unknown>)
          .filter(([, entry]) => !isEmptyFieldValue(entry))
          .map(([key, entry]) => `${key}: ${slotDisplayText(typeof entry === 'number' ? 'decimal' : typeof entry === 'boolean' ? 'boolean' : 'string', entry, language, yesNo) ?? ''}`)
          .join(', ');
      }
      return String(value);
  }
}

/** The composite slots already warned about, by their component factory. */
const warnedComposites = new WeakSet<AdminComponentFactory>();

/** The kit's empty fact: a dash hidden from assistive technology, and "not set" said. */
function NotSet(props: { readonly text: string }): ReactNode {
  return (
    <>
      <span aria-hidden="true" className="text-muted-foreground">
        —
      </span>
      <span className="sr-only">{props.text}</span>
    </>
  );
}

/**
 * The module-off notice in the place of a slot field whose save found its
 * module gone. It replaces the control the focus was on, so it takes the
 * focus (WCAG 2.4.3), which also has it read (4.1.3) — a live region mounted
 * with its text already in it is not reliably announced.
 */
function DiscardedSlotNotice(props: { readonly text: string }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div ref={ref} tabIndex={-1} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Alert variant="warning" live="off">
        <AlertDescription>{props.text}</AlertDescription>
      </Alert>
    </div>
  );
}

/** A slot field: the kit renders the label, help and error; the module's component the input only. */
function DeclaredSlotField(props: DeclaredSlotFieldProps): ReactNode {
  const Component = lazyComponentOf(props.slot.component) as unknown as ComponentType<FieldSlotProps>;
  const { t } = useTranslationContext();
  if (props.inline !== undefined) {
    const { inline } = props;
    const type = props.slot.type;
    // A composite or a list is drawn as a group: its label names it.
    const group = type === 'composite' || type.endsWith('[]');
    const Display = props.slot.display === undefined ? null : (lazyComponentOf(props.slot.display) as unknown as ComponentType<{ value: unknown }>);
    const boundary = (child: ReactNode): ReactNode => (
      <ZoneErrorBoundary module={props.slot.module} zone={`field:${props.formId}`}>
        <Suspense fallback={null}>{child}</Suspense>
      </ZoneErrorBoundary>
    );
    if (inline.failed) {
      return (
        <div>
          <p className="text-xs text-muted-foreground">{props.label}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">{t('core', 'common.inlineEdit.loadFailed')}</p>
        </div>
      );
    }
    if (inline.loading) {
      return (
        <div aria-busy="true">
          <p className="text-xs text-muted-foreground">{props.label}</p>
          <span aria-hidden="true" className="mt-1 block h-4 w-24 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <span className="sr-only">{t('core', 'common.state.loading')}</span>
        </div>
      );
    }
    if (import.meta.env.DEV && type === 'composite' && Display === null && !warnedComposites.has(props.slot.component)) {
      // The `key: value` fallback says a composite, but its own `display` says it well. Once per contribution.
      warnedComposites.add(props.slot.component);
      console.warn(`[declared-form] composite slot '${props.slot.module}.${props.slot.key}' has no display component; it should supply one.`);
    }
    const text = Display === null ? slotDisplayText(type, props.value, inline.language, (yes) => t('core', yes ? 'customFields.value.yes' : 'customFields.value.no')) : null;
    return (
      <InlineEdit<unknown>
        label={props.label}
        canEdit={!props.readOnly}
        group={group}
        {...(props.help === undefined ? {} : { help: props.help })}
        // Display is text, as a fact's is — never a disabled control (§3.1).
        display={
          Display !== null ? boundary(<Display value={props.value} />) : text === null ? <NotSet text={t('core', 'common.inlineEdit.notSet')} /> : text
        }
        initial={(): unknown => props.value}
        unchanged={(draft): boolean => !fieldValueChanged(props.value, draft)}
        save={inline.save}
        editor={({ id, labelId, draft, setDraft, busy, errorId, describedBy }): ReactNode =>
          boundary(
            <Component
              formId={props.formId}
              mode={props.mode}
              recordId={props.recordId}
              value={draft}
              onChange={setDraft}
              // Held while its save is under way, as a fact's control is.
              readOnly={busy}
              error={undefined}
              control={{
                id,
                ...(group ? { 'aria-labelledby': labelId } : {}),
                ...(describedBy === undefined ? {} : { 'aria-describedby': describedBy }),
                ...(errorId === undefined ? {} : { 'aria-invalid': true as const }),
              }}
              formValues={props.formValues}
            />,
          )
        }
      />
    );
  }
  return (
    <FormField label={props.label} help={props.help} error={props.error}>
      {(control) => (
        <ZoneErrorBoundary module={props.slot.module} zone={`field:${props.formId}`}>
          {/* `null`, not a spinner: a slot is an addition and must not push the host's fields around. */}
          <Suspense fallback={null}>
            <Component
              formId={props.formId}
              mode={props.mode}
              recordId={props.recordId}
              value={props.value}
              onChange={props.onChange}
              readOnly={props.readOnly}
              error={props.error}
              control={control}
              formValues={props.formValues}
            />
          </Suspense>
        </ZoneErrorBoundary>
      )}
    </FormField>
  );
}

// ---------------------------------------------------------------------------
// Provider, section, notices
// ---------------------------------------------------------------------------

const DeclaredFormContext = createContext<DeclaredFormController | null>(null);

export interface DeclaredFormProviderProps {
  readonly declared: DeclaredFormController;
  /**
   * The form `declared` was built for, named where the form renders
   * (`contracts/field-slots.md` §3). `check:admin-forms` and `endora generate`
   * read it here to know which forms a host renders (`unrendered-form`,
   * `undeclared-form`). Required (D-300.29), so the type checker reports a
   * host that forgot it before the check does. It must be the form handed to
   * {@link useDeclaredForm}. A different one throws on the first render in
   * development and in every test; a production build logs it with
   * `console.error` and renders on the controller's form.
   */
  readonly form: Pick<AdminFormDeclaration, 'id'>;
  readonly children: ReactNode;
}

export function DeclaredFormProvider({ declared, form, children }: DeclaredFormProviderProps): ReactNode {
  if (form.id !== declared.formId) {
    const mismatch = new Error(
      `[declared-form] <DeclaredFormProvider form={…}> names '${form.id}', and its controller was built for '${declared.formId}'. ` +
        'Hand the provider the form useDeclaredForm was given.',
    );
    // `check:admin-forms` reads the provider's `form` but not the hook's, so it
    // cannot see a mismatch: the first render in development and in every test
    // throws (D-300.29). A production screen keeps working on the controller's
    // form — the one its fields, rules and submission come from — and says so.
    if (import.meta.env.DEV) throw mismatch;
    console.error(mismatch);
  }
  return <DeclaredFormContext.Provider value={declared}>{children}</DeclaredFormContext.Provider>;
}

function useDeclaredFormContext(): DeclaredFormController {
  const declared = useContext(DeclaredFormContext);
  if (declared === null) {
    throw new Error('[declared-form] DeclaredFormSection was rendered outside <DeclaredFormProvider form={…} declared={useDeclaredForm(…)}>.');
  }
  return declared;
}

/** The submission of the form around this component (`field-slots.md` §3). */
export function useDeclaredFormSubmission(): DeclaredFormSubmission {
  return useDeclaredFormContext().submission();
}

export interface DeclaredFormSectionProps {
  /** A section key of the form. */
  readonly section: string;
  /**
   * Wraps the section's fields — the host's `EditorSection`, a fieldset. A
   * section left with no visible item renders nothing, its frame included (§5 step 4).
   */
  readonly frame?: (content: ReactNode) => ReactNode;
  readonly className?: string;
}

/** One section of the declared form, laid out (`field-slots.md` §5). */
export function DeclaredFormSection({ section, frame, className }: DeclaredFormSectionProps): ReactNode {
  const declared = useDeclaredFormContext();
  const laid = declared.sections.find((candidate) => candidate.key === section);
  if (laid === undefined) return null;
  const content = (
    <div className={cn('space-y-4', className)} data-declared-section={section}>
      {laid.items.map((item) => (
        <Fragment key={`${item.kind}:${item.key}`}>{declared.renderItem(item.kind, item.key)}</Fragment>
      ))}
    </div>
  );
  return frame === undefined ? content : frame(content);
}

const warnedTabFields = new Set<string>();

export interface ContributedTabFieldsProps {
  readonly className?: string;
}

/**
 * The slot fields a module anchored to its own contributed record tab
 * (`specs/197-universal-record-tabs/` FR-050 – FR-052,
 * `contracts/record-tab-participation.md` P4), rendered where the module's
 * panel puts it:
 *
 * ```tsx
 * export default function CreditPanel({ organizationId }: AdminZoneProps<'organization.detail.tabs'>) {
 *   return (
 *     <EditorSection title={t('credit.title')}>
 *       <ContributedTabFields />
 *       <CreditHistory organizationId={organizationId} />
 *     </EditorSection>
 *   );
 * }
 * ```
 *
 * It reads the host's `DeclaredFormProvider` and the panel's contribution
 * context, and renders the panel's module's slots anchored
 * `{ tab: '<this tab>' }` in layout order — through `FormField`, or `InlineEdit`
 * on a host whose form saves slots inline — with every 193 rule unchanged: the
 * served `slotPermissions` decide read-only, a module whose key the host read
 * did not serve shows none, and the values ride in the host's one request.
 * Nothing renders outside a provider, outside a contributed tab, or under a
 * form the zone's host does not list in `RECORD_TAB_HOSTS[…].slotForms`; each
 * warns once in development.
 */
export function ContributedTabFields({ className }: ContributedTabFieldsProps): ReactNode {
  const declared = useContext(DeclaredFormContext);
  const contribution = useZoneContribution();
  const tabId = contribution?.tabId;
  let refusal: string | null = null;
  if (contribution === null || tabId === undefined) {
    refusal = 'ContributedTabFields renders only inside a contributed record tab’s panel; it renders nothing here.';
  } else if (declared === null) {
    refusal = `ContributedTabFields in '${contribution.module}''s tab '${tabId}' is outside the host's <DeclaredFormProvider>; it renders nothing.`;
  } else {
    const host: RecordTabHostDeclaration | null = isRecordTabZoneName(contribution.zone) ? RECORD_TAB_HOSTS[contribution.zone] : null;
    const listed = host?.slotForms ?? [];
    if (!listed.includes(declared.formId)) {
      refusal =
        `ContributedTabFields in '${contribution.module}''s tab '${tabId}' is under the form '${declared.formId}', which the host of ` +
        `'${contribution.zone}' does not list in RECORD_TAB_HOSTS slotForms; it renders nothing.`;
    }
  }
  useEffect(() => {
    if (refusal === null || !import.meta.env.DEV || warnedTabFields.has(refusal)) return;
    warnedTabFields.add(refusal);
    console.warn(`[declared-form] ${refusal}`);
  }, [refusal]);
  if (refusal !== null || declared === null || contribution === null || tabId === undefined) return null;
  const items = (declared.tabs.get(tabId) ?? []).filter((item) => item.key.startsWith(`${contribution.module}.`));
  if (items.length === 0) return null;
  return (
    <div className={cn('space-y-4', className)} data-contributed-tab-fields={tabId}>
      {items.map((item) => (
        <Fragment key={`${item.kind}:${item.key}`}>{declared.renderItem(item.kind, item.key)}</Fragment>
      ))}
    </div>
  );
}

/**
 * The form's discarded-change notices (a slot module switched off), as the save
 * session words them.
 *
 * The polite live region is **always mounted**, empty until there is a notice
 * (issue #2060): a notice arrives after the form rendered — a module switched
 * off, a slot discarded on `COMMAND_EXTENSION_UNCLAIMED` — and a live region
 * mounted already carrying its text is not reliably announced (WCAG 4.1.3). The
 * banner inside it is static (`live="off"`), so the region is the one thing
 * that announces it. Empty, the region is `sr-only` and takes no space.
 */
export function DeclaredFormNotices(): ReactNode {
  const { notices } = useDeclaredFormContext();
  return (
    <div role="status" aria-live="polite" className="empty:sr-only">
      {notices.length === 0 ? null : (
        <Alert variant="warning" live="off">
          <AlertDescription>
            <ul className="list-disc pl-5">
              {notices.map((notice) => (
                <li key={notice}>{notice}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
