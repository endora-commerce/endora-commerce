import { useMemo, type ReactNode } from 'react';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { DeclaredFormProvider, DeclaredFormSection, useDeclaredForm, type DeclaredFieldRenderer } from '@endora-commerce/admin-kit/components';
import { EditorSection, Input } from '@endora-commerce/admin-kit/ui';
import type { AdminFormDeclaration, FieldSetDeclaration, FormLayoutDetail } from '@endora-commerce/contracts';
import { previewForm, type LayoutDraft } from '../lib/form-layout-draft.js';

const NO_VALUES: Readonly<Record<string, unknown>> = {};

/**
 * The live preview of `operator-form-layout.md` §6: the form laid out by the
 * kit's own `DeclaredFormSection`, read-only, over the effective form the
 * draft would serve — so the preview places, labels and hides exactly as the
 * host's form will once the layout is saved, slot fields of present modules
 * included.
 *
 * The screen holds no host's renderers, so each core field is drawn as a
 * read-only text input named by its key until an override names it — the
 * host's own label lives in the host's bundle, which the declaration does not
 * point to.
 */
export function FormLayoutPreview({ detail, draft }: { readonly detail: FormLayoutDetail; readonly draft: LayoutDraft }): ReactNode {
  const t = useTranslation('custom_fields');
  const form = useMemo(
    (): AdminFormDeclaration => ({ id: detail.id, fieldSet: detail.fieldSet, mode: detail.mode, sections: detail.sections }),
    [detail],
  );
  const fieldSet = useMemo(
    (): Pick<FieldSetDeclaration, 'id' | 'fields'> => ({
      id: detail.fieldSet,
      fields: detail.fields
        .filter((entry) => entry.core !== null)
        .map((entry) => ({ key: entry.key, type: 'string', required: entry.core!.required, accepts: [] })),
    }),
    [detail],
  );
  const render = useMemo(() => {
    const renderers: Record<string, DeclaredFieldRenderer> = {};
    for (const key of detail.sections.flatMap((section) => section.keys)) {
      renderers[key] = {
        label: key,
        input: (p) => <Input {...p.control} readOnly value="" {...(p.placeholder === undefined ? {} : { placeholder: p.placeholder })} />,
      };
    }
    return renderers;
  }, [detail]);
  const effective = useMemo(() => previewForm(detail, draft), [detail, draft]);

  const declared = useDeclaredForm({
    form,
    fieldSet,
    recordId: null,
    values: NO_VALUES,
    initialValues: NO_VALUES,
    onChange: () => undefined,
    readOnly: true,
    effective,
    render,
  });

  return (
    <EditorSection title={t('formLayout.editor.preview.title')} description={t('formLayout.editor.preview.description')} chrome="card">
      <DeclaredFormProvider form={form} declared={declared}>
        <div className="space-y-4">
          {detail.sections.map((section) => (
            <DeclaredFormSection
              key={section.key}
              section={section.key}
              frame={(content) => (
                <fieldset className="space-y-3">
                  <legend className="mb-2 text-sm font-medium">{t('formLayout.editor.section', { section: section.key })}</legend>
                  {content}
                </fieldset>
              )}
            />
          ))}
        </div>
      </DeclaredFormProvider>
    </EditorSection>
  );
}
