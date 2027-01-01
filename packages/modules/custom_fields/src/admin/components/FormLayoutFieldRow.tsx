import { useId, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, TriangleAlert } from 'lucide-react';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { LocalizedTextFields, ReorderControls, type ContentLanguageOffer } from '@endora-commerce/admin-kit/components';
import { Badge, Button, FormField, Select, Switch } from '@endora-commerce/admin-kit/ui';
import {
  FORM_LAYOUT_TEXT_LIMITS,
  LANGUAGE_FALLBACK,
  OPERATOR_KINDS,
  pickOperatorText,
  type EffectiveText,
  type FormLayoutDetail,
  type FormLayoutLockReason,
  type FormLayoutRowStatus,
  type OperatorKind,
} from '@endora-commerce/contracts';
import {
  TEXT_KINDS,
  codeLayerOf,
  longLanguages,
  positionOf,
  resetKind,
  sameState,
  setsKind,
  type FieldIssue,
  type OperatorPosition,
  type OperatorState,
  type TextKind,
} from '../lib/form-layout-draft.js';
import {
  kindList,
  originLabels,
  overrideCodeLabels,
  rowStatusExplanations,
  rowStatusLabels,
} from '../lib/form-layout-labels.js';
import { offerFor, withMember, withoutStatus, withText } from './localized-label.js';

type Field = FormLayoutDetail['fields'][number];

/** One row of the editor: a core field (or a family member), or a slot field. */
export interface FieldRowModel {
  readonly key: string;
  /** The detail's entry for a core key; `null` for a slot. */
  readonly entry: Field | null;
  /** A slot's label from its contributor's bundle, and its module; `null` for a core key or a slot nobody contributes. */
  readonly slot: { readonly label: string | null; readonly module: string } | null;
  /**
   * The host label of a core field, already in the reader's language.
   * `null` for a slot, or a field whose declaration names no `labelKey`.
   * The group's accessible name stays the key.
   */
  readonly label: string | null;
  readonly status: FormLayoutRowStatus;
  /** Whether to show `status` — not for every field of a form whose owner is off, which the page says once. */
  readonly showStatus: boolean;
  readonly notices: readonly 'position-fallback'[];
  readonly accepts: readonly OperatorKind[];
  readonly locks: readonly { readonly kind: OperatorKind; readonly reason: FormLayoutLockReason }[];
  /** The operator may change it here: writes allowed, and the layer applies to it. */
  readonly editable: boolean;
  /** It holds a row the form does not apply, which the operator may remove at once. */
  readonly removable: boolean;
}

export interface FormLayoutFieldRowProps {
  readonly model: FieldRowModel;
  readonly state: OperatorState;
  /** What was read: the operator's stored row as a state. */
  readonly stored: OperatorState;
  readonly issues: readonly FieldIssue[];
  /** The languages a text is written in, as the page read them (issue #2599). */
  readonly languageOffer: ContentLanguageOffer;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onChange: (next: OperatorState) => void;
  /** The kit's reorder within the field's section; absent where the field cannot move. */
  readonly move?: { readonly isFirst: boolean; readonly isLast: boolean; readonly onMove: (delta: number) => void };
  readonly onRemove?: () => void;
  /** The form's sections and core keys, for the position choices. Values stay the keys. */
  readonly sections: readonly string[];
  readonly formKeys: readonly string[];
  /** Resolved section titles and core-field labels. A missing key falls back to the key. */
  readonly sectionLabels: ReadonlyMap<string, string>;
  readonly fieldLabels: ReadonlyMap<string, string>;
}

const TEXT_PROPERTY: Readonly<Record<TextKind, 'labels' | 'helps' | 'placeholders'>> = {
  label: 'labels',
  help: 'helps',
  placeholder: 'placeholders',
};

/** The position as the select stores it: `''`, `section:<s>`, `before:<k>` or `after:<k>`. */
function encodePosition(position: OperatorPosition | null): string {
  if (position === null) return '';
  if (position.before !== undefined) return `before:${position.before}`;
  if (position.after !== undefined) return `after:${position.after}`;
  if (position.section !== undefined) return `section:${position.section}`;
  return '';
}

function decodePosition(value: string): OperatorPosition | null {
  const at = value.indexOf(':');
  if (at === -1) return null;
  const [where, target] = [value.slice(0, at), value.slice(at + 1)];
  if (where === 'before') return { before: target };
  if (where === 'after') return { after: target };
  if (where === 'section') return { section: target };
  return null;
}

export function FormLayoutFieldRow(props: FormLayoutFieldRowProps): ReactNode {
  const { model, state, stored, issues, expanded } = props;
  const editable = model.editable;
  const t = useTranslation('custom_fields');
  const { t: translate, language: readerLanguage } = useTranslationContext();
  const baseId = useId();
  const nameId = `${baseId}-name`;
  const panelId = `${baseId}-panel`;
  const { key, entry } = model;
  /** The texts whose folded languages are open (issue #3775); kept while the row is folded itself. */
  const [openTexts, setOpenTexts] = useState<ReadonlySet<TextKind>>(() => new Set());

  const lockOf = (kind: OperatorKind): FormLayoutLockReason | null => model.locks.find((lock) => lock.kind === kind)?.reason ?? null;
  const accepts = (kind: OperatorKind): boolean => model.accepts.includes(kind);
  const issueOf = (kind: OperatorKind): FieldIssue | undefined => issues.find((issue) => issue.kind === kind);
  const issueText = (issue: FieldIssue | undefined): string | undefined => {
    if (issue === undefined) return undefined;
    if (issue.code === 'too-long' && issue.kind in TEXT_PROPERTY) {
      return t('formLayout.error.too-long', { limit: FORM_LAYOUT_TEXT_LIMITS[issue.kind as TextKind] });
    }
    return overrideCodeLabels.label(t, issue.code);
  };
  /** A text's refusal at the languages it is about: a missing one is English's, a long one each that is too long. */
  const textErrors = (kind: TextKind): Record<string, string> => {
    const issue = issueOf(kind);
    const text = issueText(issue);
    if (issue === undefined || text === undefined) return {};
    const long = issue.code === 'too-long' ? longLanguages(kind, state[TEXT_PROPERTY[kind]]) : [];
    return Object.fromEntries((long.length > 0 ? long : [LANGUAGE_FALLBACK]).map((language) => [language, text]));
  };
  const codeModule = (predicate: (values: Field['code'][number]['values']) => boolean): string | null =>
    entry?.code.find((layer) => predicate(layer.values))?.module ?? null;
  // A code layer's text is a key of its own module's bundle (FR-021).
  const textOf = (text: EffectiveText): string => (text.source === 'code' ? translate(text.module, text.key) : pickOperatorText(text.text, readerLanguage, null));

  const change = (next: OperatorState): void => props.onChange(next);
  const resetButton = (kind: OperatorKind): ReactNode => {
    if (!editable || !setsKind(state, kind)) return null;
    const fromCode =
      kind === 'position'
        ? codeModule((values) => values.position !== undefined) !== null
        : kind === 'label' || kind === 'help' || kind === 'placeholder'
          ? codeLayerOf(entry ?? undefined, kind) !== null
          : false;
    const label = fromCode ? t('formLayout.reset.toDeployment') : model.slot !== null ? t('formLayout.reset.toModule') : t('formLayout.reset.toCore');
    return (
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto min-h-11 px-0 sm:min-h-0"
        // The visible words first, so the name holds them (WCAG 2.5.3), then the kind it resets.
        aria-label={t('formLayout.reset.named', { action: label, kind: t(`formLayout.kind.${kind}`) })}
        onClick={(): void => change(resetKind(state, kind))}
      >
        {label}
      </Button>
    );
  };

  const sectionName = (key: string): string => props.sectionLabels.get(key) ?? key;
  const fieldName = (key: string): string => props.fieldLabels.get(key) ?? key;
  const describePosition = (position: OperatorPosition): string =>
    position.before !== undefined
      ? t('formLayout.position.before', { field: fieldName(position.before) })
      : position.after !== undefined
        ? t('formLayout.position.after', { field: fieldName(position.after) })
        : t('formLayout.position.section', { section: sectionName(position.section ?? '') });

  // --- the always-visible layers --------------------------------------------------------
  const operatorKinds = OPERATOR_KINDS.filter((kind) => setsKind(stored, kind));
  const layers: ReactNode[] = [];
  if (model.slot === null) {
    layers.push(
      entry?.core == null
        ? t('formLayout.layer.coreNone')
        : t(entry.core.required ? 'formLayout.layer.coreRequired' : 'formLayout.layer.core', { section: sectionName(entry.core.section) }),
    );
    for (const layer of entry?.code ?? []) {
      layers.push(t('formLayout.layer.code', { origin: originLabels.label(t, layer.origin), module: layer.module, kinds: kindList(t, layer.kinds) }));
    }
  } else {
    layers.push(t('formLayout.field.slotOf', { module: model.slot.module }));
  }
  layers.push(operatorKinds.length === 0 ? t('formLayout.layer.operatorNone') : t('formLayout.layer.operator', { kinds: kindList(t, operatorKinds) }));
  const dirty = !sameState(stored, state);

  // --- the editor -----------------------------------------------------------------------
  const textGroup = (kind: TextKind): ReactNode => {
    if (!accepts(kind)) return null;
    const property = TEXT_PROPERTY[kind];
    // The languages' status line is said once, at the row's first text.
    const all = offerFor(props.languageOffer, Object.keys(stored[property]));
    const offer = TEXT_KINDS.find((text) => accepts(text.kind))?.kind === kind ? all : withoutStatus(all);
    const code = codeLayerOf(entry ?? undefined, kind);
    return (
      <fieldset key={kind} className="space-y-2">
        <legend className="text-sm font-medium">{t(`formLayout.input.texts.${kind}`)}</legend>
        {code !== null ? (
          <p className="text-xs text-muted-foreground">{t('formLayout.input.codeValue', { module: code.module, text: textOf(code.text) })}</p>
        ) : null}
        {offer === null ? null : (
          <LocalizedTextFields
            idBase={`${baseId}-${kind}`}
            offer={offer}
            source="translationLanguages"
            values={state[property]}
            onChange={(language, text): void => change({ ...state, [property]: withText(state[property], language, text) })}
            fieldLabel={(language): string => t(`formLayout.input.${kind}`, { language })}
            multiline={kind === 'help'}
            disabled={!editable}
            errors={textErrors(kind)}
            // English is required, so it stays in view.
            fold={{
              name: t('formLayout.input.textOf', { kind: t(`formLayout.input.texts.${kind}`), field: model.label ?? model.slot?.label ?? key }),
              open: openTexts.has(kind),
              onOpenChange: (open): void => setOpenTexts((current) => withMember(current, kind, open)),
              always: [LANGUAGE_FALLBACK],
            }}
          />
        )}
        {resetButton(kind)}
      </fieldset>
    );
  };

  const positionControl = (): ReactNode => {
    if (!accepts('position')) return null;
    const issue = issueOf('position');
    const code = entry?.code.find((layer) => layer.values.position !== undefined);
    const anchors = props.formKeys.filter((candidate) => candidate !== key);
    return (
      <div className="space-y-1">
        {code?.values.position !== undefined ? (
          <p className="text-xs text-muted-foreground">
            {t('formLayout.position.codeValue', { module: code.module, position: describePosition(positionOf(code.values.position)) })}
          </p>
        ) : null}
        <FormField label={t('formLayout.input.position')} error={issueText(issue)}>
          <Select
            value={encodePosition(state.position)}
            disabled={!editable}
            onChange={(event): void => change({ ...state, position: decodePosition(event.target.value) })}
          >
            <option value="">{t('formLayout.position.default')}</option>
            <optgroup label={t('formLayout.position.sections')}>
              {props.sections.map((section) => (
                <option key={section} value={`section:${section}`}>
                  {t('formLayout.position.section', { section: sectionName(section) })}
                </option>
              ))}
            </optgroup>
            <optgroup label={t('formLayout.position.beforeGroup')}>
              {anchors.map((anchor) => (
                <option key={anchor} value={`before:${anchor}`}>
                  {t('formLayout.position.before', { field: fieldName(anchor) })}
                </option>
              ))}
            </optgroup>
            <optgroup label={t('formLayout.position.afterGroup')}>
              {anchors.map((anchor) => (
                <option key={anchor} value={`after:${anchor}`}>
                  {t('formLayout.position.after', { field: fieldName(anchor) })}
                </option>
              ))}
            </optgroup>
          </Select>
        </FormField>
        {resetButton('position')}
      </div>
    );
  };

  const flagControl = (kind: 'hidden' | 'readOnly'): ReactNode => {
    const lock = lockOf(kind);
    if (kind === 'hidden' && lock === 'required') return <p className="text-sm text-muted-foreground">{t('formLayout.lock.required')}</p>;
    if (!accepts(kind)) return null;
    const label = t(kind === 'hidden' ? 'formLayout.input.hidden' : 'formLayout.input.readOnly');
    const issue = issueText(issueOf(kind));
    let checked = state[kind];
    let reason: string | undefined;
    if (lock === 'not-fillable') {
      checked = false;
      reason = t(kind === 'hidden' ? 'formLayout.lock.notFillable.hidden' : 'formLayout.lock.notFillable.readOnly');
    } else if (lock === 'code-hidden' || lock === 'code-read-only') {
      checked = true;
      const module = codeModule((values) => (kind === 'hidden' ? values.hidden === true : values.readOnly === true)) ?? '';
      reason = t(lock === 'code-hidden' ? 'formLayout.lock.codeHidden' : 'formLayout.lock.codeReadOnly', { module });
    }
    return (
      <FormField label={label} error={issue}>
        <Switch
          checked={checked}
          disabled={!editable}
          {...(reason === undefined ? {} : { disabledReason: reason })}
          onCheckedChange={(next): void => change({ ...state, [kind]: next })}
        />
      </FormField>
    );
  };

  const notAccepted = (model.entry === null ? OPERATOR_KINDS.filter((kind) => !accepts(kind)) : model.locks.filter((lock) => lock.reason === 'not-accepted').map((lock) => lock.kind));

  return (
    <div role="group" aria-labelledby={nameId} data-form-layout-key={key} className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span id={nameId} className="font-mono text-sm font-medium break-all">
          {key}
        </span>
        {model.label !== null ? <span className="text-sm text-muted-foreground">{model.label}</span> : null}
        {model.slot?.label ? <span className="text-sm text-muted-foreground">{model.slot.label}</span> : null}
        {entry?.core?.required ? <Badge variant="secondary">{t('formLayout.field.required')}</Badge> : null}
        {model.showStatus && model.status !== 'active' ? <Badge variant="warning">{rowStatusLabels.label(t, model.status)}</Badge> : null}
        {dirty ? <Badge variant="outline">{t('formLayout.field.unsaved')}</Badge> : null}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {props.move !== undefined ? (
            <ReorderControls name={key} isFirst={props.move.isFirst} isLast={props.move.isLast} disabled={false} onMove={props.move.onMove} />
          ) : null}
          {props.onRemove !== undefined ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 sm:min-h-8"
              aria-label={t('formLayout.remove.named', { field: key })}
              onClick={props.onRemove}
            >
              {t('formLayout.remove')}
            </Button>
          ) : null}
          {model.status === 'active' || model.status === 'owner-absent' ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-11 sm:min-h-8"
              aria-expanded={expanded}
              {...(expanded ? { 'aria-controls': panelId } : {})}
              aria-label={t('formLayout.field.adjustNamed', { field: key })}
              onClick={props.onToggle}
            >
              {t('formLayout.field.adjust')}
              {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
            </Button>
          ) : null}
        </div>
      </div>
      <ul className="space-y-0.5 text-xs text-muted-foreground">
        {layers.map((layer, index) => (
          <li key={index}>{layer}</li>
        ))}
      </ul>
      {model.showStatus && model.status !== 'active' ? (
        <p className="text-sm">{rowStatusExplanations.label(t, model.status)}</p>
      ) : null}
      {model.notices.includes('position-fallback') ? (
        <p className="flex items-start gap-1.5 text-sm text-[var(--warn-soft-fg)]">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t('formLayout.notice.positionFallback')}
        </p>
      ) : null}
      {expanded && (model.status === 'active' || model.status === 'owner-absent') ? (
        <div id={panelId} className="space-y-4 border-l-2 border-border pl-4">
          {textGroup('label')}
          {textGroup('help')}
          {textGroup('placeholder')}
          {positionControl()}
          {flagControl('hidden')}
          {flagControl('readOnly')}
          {notAccepted.length > 0 ? (
            <p className="text-sm text-muted-foreground">{t('formLayout.lock.notAccepted', { kinds: kindList(t, notAccepted) })}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
