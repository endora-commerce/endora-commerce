import { supportedLanguageOf, type FormDefinition, type FormFieldErrorCode } from '@endora-commerce/contracts';

/** Reads one sentence of a module's bundle in a translation language. */
export type BundleTranslate = (moduleId: string, key: string, language: string) => Promise<string>;

/**
 * One sentence per refused field, in the submission language (research R-24): the version's
 * `fields.<id>.errors.<code>` when the operator wrote one (default-language fallback included),
 * else the built-in `validation.<code>` of this module's bundle. An address part's key is
 * `<key>.<part>`; its override is the address field's.
 */
export async function fieldMessages(
  definition: FormDefinition,
  errors: readonly { fieldKey: string; code: FormFieldErrorCode }[],
  text: (textId: string) => string | undefined,
  language: string,
  translate: BundleTranslate,
): Promise<{ fieldKey: string; code: FormFieldErrorCode; message: string }[]> {
  const idByKey = new Map<string, string>();
  for (const section of definition.sections) {
    for (const field of section.fields) if ('key' in field) idByKey.set(field.key, field.id);
  }
  const bundleLanguage = supportedLanguageOf(language);
  return Promise.all(
    errors.map(async (error) => {
      const fieldId = idByKey.get(error.fieldKey) ?? idByKey.get(error.fieldKey.split('.')[0]!);
      const override = fieldId === undefined ? undefined : text(`fields.${fieldId}.errors.${error.code}`);
      const message = override ?? (await translate('forms', `validation.${error.code}`, bundleLanguage));
      return { fieldKey: error.fieldKey, code: error.code, message };
    }),
  );
}
