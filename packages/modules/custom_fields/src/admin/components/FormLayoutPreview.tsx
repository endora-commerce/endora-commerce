import { useMemo, type ReactNode } from 'react';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { declaredFormLayout } from '@endora-commerce/admin-kit/lib';
import { EditorSection, FormField, Input } from '@endora-commerce/admin-kit/ui';
import type { OwnedFieldContribution } from '@endora-commerce/admin-kit/zones';
import type { EffectiveText, FormLayoutDetail, FormLayoutSlot } from '@endora-commerce/contracts';
import { previewForm, type LayoutDraft } from '../lib/form-layout-draft.js';

const NO_VALUES: Readonly<Record<string, unknown>> = {};

export interface FormLayoutPreviewProps {
  readonly detail: FormLayoutDetail;
  readonly draft: LayoutDraft;
  /** The slot contributions the reader would see on this form: present modules, permitted. */
  readonly slots: readonly OwnedFieldContribution[];
}

/**
 * The live preview of `operator-form-layout.md` §6: the form laid out over
 * the effective form the unsaved draft would serve, through the kit's pure
 * `declaredFormLayout` — the same layout a host's `DeclaredFormSection`
 * renders, operator slot rows included (D-300.17) — and drawn as plain
 * read-only inputs.
 *
 * **It mounts no declared form** (`DeclaredFormProvider`, `useDeclaredForm`).
 * Those mark a *host render* of one declared form, which `check:admin-forms`
 * resolves to an imported declaration to tell rendered forms from unrendered
 * ones; this screen draws whichever form the operator opened and holds no host
 * renderers. So a core field is named by its effective label, else its key —
 * the host's own label lives in the host's bundle, which the declaration does
 * not point to — and a slot by the operator's label, else its contribution's.
 */
export function FormLayoutPreview({ detail, draft, slots }: FormLayoutPreviewProps): ReactNode {
  const t = useTranslation('custom_fields');
  const { t: translate, language } = useTranslationContext();
  const effective = useMemo(() => previewForm(detail, draft), [detail, draft]);

  const textOf = (text: EffectiveText | undefined): string | undefined => {
    if (text === undefined) return undefined;
    if (text.source === 'code') return translate(text.module, text.key);
    // Never another language's text (FR-092).
    return text.text[language];
  };

  const sections = useMemo(() => {
    const layoutSlots = slots.map(
      (slot): FormLayoutSlot => ({
        moduleId: slot.module,
        key: slot.key,
        anchor: slot.anchor,
        weight: slot.weight,
        ...(slot.visibleWhen === undefined ? {} : { visibleWhen: slot.visibleWhen }),
      }),
    );
    return declaredFormLayout({ form: { sections: detail.sections }, effective, slots: layoutSlots, values: NO_VALUES });
  }, [detail.sections, effective, slots]);

  const fieldOf = new Map(effective.fields.map((field) => [field.key, field]));
  const requiredOf = new Map(detail.fields.map((entry) => [entry.key, entry.core?.required === true]));
  const slotOf = new Map(slots.map((slot) => [`${slot.module}.${slot.key}`, slot]));
  const slotRowOf = new Map((effective.slots ?? []).map((row) => [row.key, row]));

  return (
    <EditorSection title={t('formLayout.editor.preview.title')} description={t('formLayout.editor.preview.description')} chrome="card">
      <div className="space-y-4">
        {sections.map((section) => (
          <fieldset key={section.key} className="space-y-3">
            <legend className="mb-2 text-sm font-medium">{t('formLayout.editor.section', { section: section.key })}</legend>
            {section.items.map((item) => {
              if (item.kind === 'slot') {
                const slot = slotOf.get(item.key);
                if (slot === undefined) return null;
                const row = slotRowOf.get(item.key);
                const help = textOf(row?.help) ?? (slot.helpKey === undefined ? undefined : translate(slot.module, slot.helpKey));
                return (
                  <FormField key={`slot:${item.key}`} label={textOf(row?.label) ?? translate(slot.module, slot.labelKey)} {...(help === undefined ? {} : { help })}>
                    <Input readOnly value="" />
                  </FormField>
                );
              }
              const field = fieldOf.get(item.key);
              const help = textOf(field?.help);
              const placeholder = textOf(field?.placeholder);
              return (
                <FormField
                  key={`field:${item.key}`}
                  label={textOf(field?.label) ?? item.key}
                  required={requiredOf.get(item.key) === true}
                  {...(help === undefined ? {} : { help })}
                >
                  <Input readOnly value="" {...(placeholder === undefined ? {} : { placeholder })} />
                </FormField>
              );
            })}
          </fieldset>
        ))}
      </div>
    </EditorSection>
  );
}
