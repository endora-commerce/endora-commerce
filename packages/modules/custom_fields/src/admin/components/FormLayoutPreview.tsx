import { useMemo, type ReactNode } from 'react';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { declaredFormLayout, declaredFormTabs, effectiveTextOf } from '@endora-commerce/admin-kit/lib';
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
  /** The label of a contributed record tab a slot is anchored to (spec 197 FR-051); default its id. */
  readonly tabLabel?: (tab: string) => string;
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
 * renderers. A core field is named by its effective label (an operator or
 * deployment override), else the host label the declaration's `labelKey`
 * points at (`core.label`), else its key. A section is named the same way
 * from its own `labelKey`, else the section fallback. A slot is named by the
 * operator's label, else its contribution's.
 */
export function FormLayoutPreview({ detail, draft, slots, tabLabel = (tab): string => tab }: FormLayoutPreviewProps): ReactNode {
  const t = useTranslation('custom_fields');
  const { t: translate, language } = useTranslationContext();
  const effective = useMemo(() => previewForm(detail, draft), [detail, draft]);

  const textOf = (text: EffectiveText | undefined): string | undefined => effectiveTextOf(text, translate, language);

  const layoutSlots = useMemo(
    () =>
      slots.map(
      (slot): FormLayoutSlot => ({
        moduleId: slot.module,
        key: slot.key,
        anchor: slot.anchor,
        weight: slot.weight,
        ...(slot.visibleWhen === undefined ? {} : { visibleWhen: slot.visibleWhen }),
      }),
      ),
    [slots],
  );
  const sections = useMemo(
    () => declaredFormLayout({ form: { sections: detail.sections }, effective, slots: layoutSlots, values: NO_VALUES }),
    [detail.sections, effective, layoutSlots],
  );
  // `specs/197-universal-record-tabs/` WP-14: the slots laid out on a contributed record tab, which
  // no section of the form holds — one group per tab, in the tab's own order.
  const tabs = useMemo(() => [...declaredFormTabs({ effective, slots: layoutSlots, values: NO_VALUES })], [effective, layoutSlots]);

  const fieldOf = new Map(effective.fields.map((field) => [field.key, field]));
  const coreOf = new Map(detail.fields.map((entry) => [entry.key, entry.core]));
  const sectionLabelOf = new Map(detail.sections.map((section) => [section.key, section.label]));
  const requiredOf = new Map(detail.fields.map((entry) => [entry.key, entry.core?.required === true]));
  const slotOf = new Map(slots.map((slot) => [`${slot.module}.${slot.key}`, slot]));
  const slotRowOf = new Map((effective.slots ?? []).map((row) => [row.key, row]));
  const slotField = (key: string): ReactNode => {
    const slot = slotOf.get(key);
    if (slot === undefined) return null;
    const row = slotRowOf.get(key);
    const help = textOf(row?.help) ?? (slot.helpKey === undefined ? undefined : translate(slot.module, slot.helpKey));
    return (
      <FormField key={`slot:${key}`} label={textOf(row?.label) ?? translate(slot.module, slot.labelKey)} {...(help === undefined ? {} : { help })}>
        <Input readOnly value="" />
      </FormField>
    );
  };

  return (
    <EditorSection title={t('formLayout.editor.preview.title')} description={t('formLayout.editor.preview.description')} chrome="card">
      <div className="space-y-4">
        {sections.map((section) => (
          <fieldset key={section.key} className="space-y-3">
            <legend className="mb-2 text-sm font-medium">
              {textOf(sectionLabelOf.get(section.key)) ?? t('formLayout.editor.section', { section: section.key })}
            </legend>
            {section.items.map((item) => {
              if (item.kind === 'slot') return slotField(item.key);
              const field = fieldOf.get(item.key);
              const help = textOf(field?.help);
              const placeholder = textOf(field?.placeholder);
              return (
                <FormField
                  key={`field:${item.key}`}
                  label={textOf(field?.label) ?? textOf(coreOf.get(item.key)?.label) ?? item.key}
                  required={requiredOf.get(item.key) === true}
                  {...(help === undefined ? {} : { help })}
                >
                  <Input readOnly value="" {...(placeholder === undefined ? {} : { placeholder })} />
                </FormField>
              );
            })}
          </fieldset>
        ))}
        {tabs.map(([tab, items]) =>
          items.length === 0 ? null : (
            <fieldset key={`tab:${tab}`} className="space-y-3">
              <legend className="mb-2 text-sm font-medium">{t('formLayout.editor.slots.onTab', { tab: tabLabel(tab) })}</legend>
              {items.map((item) => slotField(item.key))}
            </fieldset>
          ),
        )}
      </div>
    </EditorSection>
  );
}
