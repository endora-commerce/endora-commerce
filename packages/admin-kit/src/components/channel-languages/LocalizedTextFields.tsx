import type { ReactNode } from 'react';
import { Badge } from '../../ui/badge.js';
import { Input } from '../../ui/input.js';
import { Label } from '../../ui/label.js';
import { Textarea } from '../../ui/textarea.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { contentLanguageName, type ContentLanguageOffer } from './channel-languages.js';

/**
 * One input per content language the sales channels offer, for a short text an
 * operator names something by: a category's or an attribute's name, a payment
 * method's, a return reason's (issue #1507 for categories; issue #2600 lifted it
 * into the kit so every such editor offers the shop's languages rather than
 * exactly English and Polish).
 *
 * - Every editable language gets a field, all visible at once: a name is one
 *   short line, so a tab per language would hide which translations are
 *   missing behind a click each (Prägnanz; Hick — one glance, no switching).
 * - A stored text in a language no channel offers stays on screen, read-only
 *   (focusable, so it can still be read and copied) and flagged with a badge
 *   and a hint — text and badge, never colour alone (WCAG 1.4.1).
 * - While the channels load, when they cannot be read, or when none offers a
 *   language, the polite status line says so; the fields fall back to the
 *   stored languages plus the admin's own (`offerContentLanguages`).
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
  /** A multi-line text (a description) rather than one line. */
  multiline?: boolean;
  /** Every field read-only, as for an operator without write access. */
  disabled?: boolean;
  /** The first editable field is required (a record named in at least one language). */
  requireFirst?: boolean;
  /** Passed to every editable input. */
  maxLength?: number;
}

export function LocalizedTextFields({
  idBase,
  offer,
  values,
  onChange,
  fieldLabel,
  multiline = false,
  disabled = false,
  requireFirst = false,
  maxLength,
}: LocalizedTextFieldsProps): ReactNode {
  const t = useTranslation('core');
  const { language: adminLanguage } = useTranslationContext();
  const label = (code: string): string => fieldLabel(contentLanguageName(code, adminLanguage), code);
  const loading = offer.degraded === 'loading';
  const field = (code: string, props: { readOnly?: boolean; required?: boolean; 'aria-describedby'?: string; className?: string }): ReactNode => {
    const common = {
      id: `${idBase}-${code}`,
      lang: code,
      value: values[code] ?? '',
      ...props,
    };
    if (props.readOnly) {
      return multiline ? <Textarea {...common} /> : <Input {...common} />;
    }
    return multiline ? (
      <Textarea {...common} disabled={disabled} maxLength={maxLength} onChange={(e): void => onChange(code, e.target.value)} />
    ) : (
      <Input {...common} disabled={disabled} maxLength={maxLength} onChange={(e): void => onChange(code, e.target.value)} />
    );
  };

  return (
    <div className="space-y-2" aria-busy={loading || undefined}>
      {/* Mounted before it has text, so the message is announced when it arrives (SC 4.1.3). */}
      <p role="status" className="text-xs text-muted-foreground">
        {offer.degraded === null ? '' : t(`localizedTextFields.${offer.degraded}`)}
      </p>
      {loading ? null : (
        <div className={multiline ? 'space-y-4' : 'grid gap-4 md:grid-cols-2'}>
          {offer.editable.map((code, index) => (
            <div key={code} className="space-y-2">
              <Label htmlFor={`${idBase}-${code}`}>{label(code)}</Label>
              {field(code, requireFirst && index === 0 ? { required: true } : {})}
            </div>
          ))}
          {offer.outside.map((code) => (
            <div key={code} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor={`${idBase}-${code}`}>{label(code)}</Label>
                <Badge variant="warning">{t('localizedTextFields.outside.badge')}</Badge>
              </div>
              {field(code, { readOnly: true, 'aria-describedby': `${idBase}-${code}-hint`, className: 'bg-muted text-muted-foreground' })}
              <p id={`${idBase}-${code}-hint`} className="text-xs text-muted-foreground">
                {t('localizedTextFields.outside.hint')}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
