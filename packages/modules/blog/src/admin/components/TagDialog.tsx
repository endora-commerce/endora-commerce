import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { ERROR_CODES, type BlogTagDetail } from '@endora-commerce/contracts';
import { LocalizedTextFields, ModalDialog, localizedTextToSave, useContentLanguageOffer } from '@endora-commerce/admin-kit/components';
import { Button, FormField, Input } from '@endora-commerce/admin-kit/ui';
import { useAdminName, useDerivedKey } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { blogClient } from '../api/blog-client.js';
import { apiErrorCode } from './list-errors.js';

/** A tag code: lower-case letters, digits and hyphens, 1–64, not starting or ending with a hyphen. */
const TAG_CODE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const TAG_CODE_MAX = 64;

/** Every language's text with its surrounding spaces removed. */
function trimmed(values: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([lang, text]) => [lang, text.trim()]));
}

export interface TagFormErrors {
  name?: string;
  code?: string;
}

/**
 * The tag form's refusals, before anything is sent: a name, and a code of the
 * shape the server takes. Exported for the tests.
 */
export function validateTagForm(
  form: { name: Readonly<Record<string, string>>; code: string },
  t: (key: string) => string,
): TagFormErrors {
  const errors: TagFormErrors = {};
  if (Object.keys(localizedTextToSave(form.name)).length === 0) errors.name = t('tagList.validation.nameRequired');
  if (!TAG_CODE.test(form.code)) errors.code = t('tagList.validation.codeInvalid');
  return errors;
}

export interface TagDialogProps {
  /** The tag to edit; without one the dialog creates a tag. */
  tag?: BlogTagDetail | null;
  onClose: () => void;
  /** After a successful save, with the code it was saved under. */
  onSaved: (code: string) => void;
}

/**
 * Create or edit a blog tag in a dialog (issue #1538, UX audit CONTENT-21),
 * opened from the list's *New tag* or a row's *Edit*, instead of a form card
 * drawn open above the list. The name and the description are written per
 * language the sales channels offer (issue #2601), and a save keeps a stored
 * language the form does not draw; the code follows the name in the admin's
 * language while creating, until the operator types one (Tesler); each refusal
 * is said at its field and linked to it; a code already taken is the server's
 * refusal, shown at the code.
 */
export function TagDialog({ tag = null, onClose, onSaved }: TagDialogProps): ReactNode {
  const t = useTranslation('blog');
  const formId = useId();
  const editing = tag !== null;
  const adminName = useAdminName();
  const [name, setName] = useState<Record<string, string>>(() => ({ ...(tag?.name ?? {}) }));
  const [code, setCode] = useState(tag?.code ?? '');
  const [description, setDescription] = useState<Record<string, string>>(() => ({ ...(tag?.description ?? {}) }));
  const nameOffer = useContentLanguageOffer(Object.keys({ ...(tag?.name ?? {}), ...(tag?.description ?? {}) }));
  const [errors, setErrors] = useState<TagFormErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const codeField = useDerivedKey({
    source: adminName(localizedTextToSave(name), ''),
    value: code,
    onChange: setCode,
    maxLength: TAG_CODE_MAX,
    enabled: !editing,
  });

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const sentCode = codeField.commit();
    const found = validateTagForm({ name, code: sentCode }, t);
    setErrors(found);
    setFailure(null);
    if (found.name || found.code) return;
    setSaving(true);
    try {
      const names = localizedTextToSave(trimmed(name));
      const descriptions = localizedTextToSave(trimmed(description));
      const hasDescription = Object.keys(descriptions).length > 0;
      if (tag) {
        await blogClient.patchTag(tag.id, {
          name: names,
          code: sentCode,
          description: hasDescription ? descriptions : null,
          version: tag.version,
        });
      } else {
        await blogClient.createTag({
          name: names,
          code: sentCode,
          ...(hasDescription ? { description: descriptions } : {}),
        });
      }
      onSaved(sentCode);
    } catch (err) {
      if (apiErrorCode(err) === ERROR_CODES.BLOG_TAG_CODE_TAKEN) {
        setErrors({ code: t('tagList.validation.codeTaken') });
      } else {
        setFailure(t('tagList.saveFailed'));
      }
      setSaving(false);
    }
  };

  return (
    <ModalDialog
      title={editing ? t('tagList.editTag') : t('tagList.newTag')}
      onClose={onClose}
      busy={saving}
      dismissOnScrim={false}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={saving} aria-busy={saving || undefined}>
            {saving ? <Loader2 size={14} aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {saving ? t('common.saving') : editing ? t('tagList.saveTag') : t('tagList.createTag')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate className="space-y-4" onSubmit={(event) => void submit(event)}>
        <LocalizedTextFields
          idBase={`${formId}-name`}
          offer={nameOffer}
          values={name}
          error={errors.name}
          fieldLabel={(language): string => t('tagList.nameLabelIn', { language })}
          onChange={(lang, value): void => setName((previous) => ({ ...previous, [lang]: value }))}
        />
        <FormField label={t('tagList.codeLabel')} required error={errors.code}>
          <Input
            value={code}
            onChange={codeField.onChange}
            onBlur={codeField.onBlur}
            className="font-mono"
            placeholder={t('tagList.codePlaceholder')}
          />
        </FormField>
        <LocalizedTextFields
          idBase={`${formId}-description`}
          offer={nameOffer}
          values={description}
          fieldLabel={(language): string => t('tagList.descriptionLabelIn', { language })}
          onChange={(lang, value): void => setDescription((previous) => ({ ...previous, [lang]: value }))}
        />
        {/* Mounted before it has text, so a failure that arrives is announced. */}
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      </form>
    </ModalDialog>
  );
}
