import type { ReactElement, ReactNode } from 'react';
import { Badge } from '../../ui/badge.js';
import { FormField } from '../../ui/form-field.js';
import { Input } from '../../ui/input.js';
import { Textarea } from '../../ui/textarea.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { contentLanguageName, type ContentLanguageOffer } from './channel-languages.js';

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
  /** One line under the last editable field. */
  hint?: ReactNode;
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
  hint,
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

  return (
    <div className="space-y-2" aria-busy={loading || undefined}>
      {/* Mounted before it has text, so the message is announced when it arrives (SC 4.1.3). */}
      <p role="status" className="text-xs text-muted-foreground">
        {offer.degraded === null ? '' : t(`${statusKey}.${offer.degraded}`)}
      </p>
      {loading ? null : (
        <div className={multiline ? 'space-y-4' : 'grid gap-4 md:grid-cols-2'}>
          {offer.editable.map((code, index) => (
            <FormField
              key={code}
              label={label(code)}
              {...(index === 0 && error ? { error } : {})}
              {...(index === last && hint ? { hint } : {})}
            >
              {control(code, false) as ReactElement}
            </FormField>
          ))}
          {offer.outside.map((code) => (
            <FormField
              key={code}
              label={label(code)}
              labelAddon={<Badge variant="warning">{t('localizedTextFields.outside.badge')}</Badge>}
              hint={t('localizedTextFields.outside.hint')}
            >
              {control(code, true) as ReactElement}
            </FormField>
          ))}
        </div>
      )}
    </div>
  );
}
