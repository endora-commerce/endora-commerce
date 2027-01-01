import { useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Badge } from '../../ui/badge.js';
import { Button } from '../../ui/button.js';
import { FormField } from '../../ui/form-field.js';
import { Input } from '../../ui/input.js';
import { Textarea } from '../../ui/textarea.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { contentLanguageName, type ContentLanguageOffer } from './channel-languages.js';

/** Up to this many languages are drawn unfolded: an English and Polish shop sees every field at once. */
const FOLD_ABOVE = 2;

/** Whether {@link LocalizedTextFields} folds `offer` when asked to: it would draw more than two languages. */
export function foldsLocalizedTexts(offer: ContentLanguageOffer): boolean {
  return offer.editable.length + offer.outside.length > FOLD_ABOVE;
}

/**
 * Folds the languages behind one button where there are more than two (issue
 * #3775), for a form that repeats the fields: an option list, a set of texts
 * per form field. The caller holds `open`, so it can open every set at once.
 */
export interface LocalizedTextFieldsFold {
  /** What the texts name, for the button's accessible name ("Red"). */
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Languages that stay in view above the button — a required one. */
  always?: readonly string[];
}

/**
 * One input per offered language, for a short text an operator names something
 * by: a category's or an attribute's name, a payment method's, a return
 * reason's (issue #1507 for categories; issue #2600 lifted it into the kit so
 * every such editor offers the shop's languages rather than exactly English and
 * Polish; issue #2713 added the enabled translation languages as a second
 * source, with a form-level error and hint).
 *
 * - Every editable language gets a field, all visible at once: a name is one
 *   short line, so a tab per language would hide which translations are
 *   missing behind a click each (Prägnanz; Hick — one glance, no switching).
 * - A stored text in a language no channel offers stays on screen, read-only
 *   (focusable, so it can still be read and copied) and flagged with a badge
 *   and a hint — text and badge, never colour alone (WCAG 1.4.1).
 * - While the languages load, when they cannot be read, or when none is
 *   offered, the polite status line says so; the fields fall back to the stored
 *   languages plus the admin's own.
 * - `fold` puts the languages behind a button that says how many are filled in,
 *   where there are more than two. A set with a refused text in the fold is
 *   open and stays so until the text is no longer refused. Closing leaves the
 *   focused field first, so a form that saves on blur saves, and focuses the button.
 * - `error` (the set needs a name in at least one language) is said at the
 *   first field, `hint` under the last, both wired through the kit's
 *   `FormField`.
 *
 * The screen keeps the whole stored map in its state and sends it back through
 * {@link localizedTextToSave}, so a language this form does not draw is kept as
 * stored rather than dropped on save.
 */
export interface LocalizedTextFieldsProps {
  /** The ids' common prefix; unique on the page. */
  idBase: string;
  offer: ContentLanguageOffer;
  values: Readonly<Record<string, string>>;
  onChange: (language: string, value: string) => void;
  /** A field's label, given the language's name in the admin's language ("Name (German)"). */
  fieldLabel: (languageName: string, code: string) => string;
  /**
   * Where the offered languages come from, for the status line: the active
   * sales channels (`useContentLanguageOffer`, the default) or the enabled
   * translation languages (`useTranslationLanguageOffer`).
   */
  source?: 'channels' | 'translationLanguages';
  /** A multi-line text (a description) rather than one line. */
  multiline?: boolean;
  /** Every field read-only, as for an operator without write access. */
  disabled?: boolean;
  /** The first editable field is required (a record named in at least one language). */
  requireFirst?: boolean;
  /** Passed to every editable input. */
  maxLength?: number;
  /** A refusal of the whole set, said at the first editable field. */
  error?: ReactNode;
  /** Refusals per language, each said at its own field; one here wins over `error`. */
  errors?: Readonly<Record<string, ReactNode>>;
  /** One line under the last editable field. */
  hint?: ReactNode;
  /** Fold more than two languages behind a button (issue #3775). */
  fold?: LocalizedTextFieldsFold;
}

export function LocalizedTextFields({
  idBase,
  offer,
  values,
  onChange,
  fieldLabel,
  source = 'channels',
  multiline = false,
  disabled = false,
  requireFirst = false,
  maxLength,
  error,
  errors,
  hint,
  fold,
}: LocalizedTextFieldsProps): ReactNode {
  const t = useTranslation('core');
  const { language: adminLanguage } = useTranslationContext();
  const label = (code: string): string => fieldLabel(contentLanguageName(code, adminLanguage), code);
  const loading = offer.degraded === 'loading';
  const statusKey = source === 'translationLanguages' ? 'localizedTextFields.languages' : 'localizedTextFields';
  const control = (code: string, readOnly: boolean): ReactNode => {
    const common = { id: `${idBase}-${code}`, lang: code, value: values[code] ?? '' };
    if (readOnly) {
      const className = 'bg-muted text-muted-foreground';
      return multiline ? <Textarea {...common} readOnly className={className} /> : <Input {...common} readOnly className={className} />;
    }
    const editable = {
      ...common,
      disabled,
      maxLength,
      required: requireFirst && code === offer.editable[0] ? true : undefined,
      onChange: (e: { target: { value: string } }): void => onChange(code, e.target.value),
    };
    return multiline ? <Textarea {...editable} /> : <Input {...editable} />;
  };
  const last = offer.editable.length - 1;
  const errorOf = (code: string): ReactNode => errors?.[code] ?? (code === offer.editable[0] ? error : undefined);

  const groupId = useId();
  const groupRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const folding = fold !== undefined && !loading && foldsLocalizedTexts(offer) ? fold : null;
  const inFold = (code: string): boolean => folding !== null && folding.always?.includes(code) !== true;
  // An error is never hidden: the set is open in the very render that brings one.
  const held = folding !== null && offer.editable.some((code) => inFold(code) && Boolean(errorOf(code)));
  const open = held || (folding?.open ?? true);
  const setOpen = folding?.onOpenChange;
  useEffect(() => {
    // Told to the caller too, so the set does not close under the hands that correct the text.
    if (held) setOpen?.(true);
    // Only a new refusal opens it; `setOpen` changes with every render of a caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held]);
  const toggle = (): void => {
    if (folding === null || held) return;
    if (open) {
      // Leave the field first: a form that saves on blur saves what was typed.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && groupRef.current?.contains(focused)) focused.blur();
      buttonRef.current?.focus();
    }
    folding.onOpenChange(!open);
  };
  const drawn = [...offer.editable, ...offer.outside];
  const filled = drawn.filter((code) => (values[code] ?? '').trim() !== '').length;
  const countText = t('localizedTextFields.fold', { filled, total: drawn.length });

  const gridClass = multiline ? 'space-y-4' : 'grid gap-4 md:grid-cols-2';
  const editableField = (code: string): ReactNode => {
    const refusal = errorOf(code);
    return (
      <FormField
        key={code}
        label={label(code)}
        {...(refusal ? { error: refusal } : {})}
        {...(code === offer.editable[last] && hint ? { hint } : {})}
      >
        {control(code, false) as ReactElement}
      </FormField>
    );
  };
  const outsideField = (code: string): ReactNode => (
    <FormField
      key={code}
      label={label(code)}
      labelAddon={<Badge variant="warning">{t('localizedTextFields.outside.badge')}</Badge>}
      hint={t('localizedTextFields.outside.hint')}
    >
      {control(code, true) as ReactElement}
    </FormField>
  );
  const pinned = folding === null ? [] : offer.editable.filter((code) => !inFold(code));

  return (
    <div className="space-y-2" aria-busy={loading || undefined}>
      {/* Mounted before it has text, so the message is announced when it arrives (SC 4.1.3). */}
      <p role="status" className="text-xs text-muted-foreground">
        {offer.degraded === null ? '' : t(`${statusKey}.${offer.degraded}`)}
      </p>
      {pinned.length > 0 ? <div className={gridClass}>{pinned.map(editableField)}</div> : null}
      {folding !== null ? (
        <Button
          ref={buttonRef}
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11 px-2 sm:min-h-9"
          aria-expanded={open}
          aria-controls={open ? groupId : undefined}
          aria-disabled={held || undefined}
          // The visible words first, so the name holds them (WCAG 2.5.3), then what they name.
          aria-label={t('localizedTextFields.fold.named', { label: countText, name: folding.name })}
          onClick={toggle}
        >
          {open ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
          {countText}
        </Button>
      ) : null}
      {loading || !open ? null : (
        <div ref={groupRef} id={groupId} className={gridClass}>
          {offer.editable.filter((code) => folding === null || inFold(code)).map(editableField)}
          {offer.outside.map(outsideField)}
        </div>
      )}
    </div>
  );
}
