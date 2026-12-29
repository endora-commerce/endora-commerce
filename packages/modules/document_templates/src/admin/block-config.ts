import type { ComponentConfig, Field } from '@puckeditor/core';
import type { DocumentBuilderComponent, DocumentFieldDescriptor } from '@endora-commerce/contracts';
import { createColorField, withTranslatedFields } from '@endora-commerce/page-builder-core';
import { editorConfigFromDescriptor, type DocumentBlockEditorConfig } from '@endora-commerce/page-builder-core/contributions';

type TranslateInScope = (scope: string, key: string) => string;

/** A descriptor field as a Puck field: colours get the picker, the rest map one to one. */
export function puckField(field: DocumentFieldDescriptor): Field {
  const label = field.label ?? '';
  switch (field.type) {
    case 'color':
      return createColorField({ label }) as Field;
    case 'select':
    case 'radio':
      return (field.options?.length ?? 0) > 0
        ? ({ type: field.type, label, options: [...(field.options ?? [])] } as Field)
        : { type: 'text', label };
    case 'number':
      // The editor's field drops a value above `max` as it is typed. A `min` above zero is not given
      // to it: the first digit of a two-digit number would be dropped too.
      return {
        type: 'number',
        label,
        ...(field.min !== undefined && field.min <= 0 ? { min: field.min } : {}),
        ...(field.max !== undefined ? { max: field.max } : {}),
      };
    case 'textarea':
    case 'richtext':
      return { type: 'textarea', label };
    default:
      return { type: 'text', label };
  }
}

/** `undefined` where `scope` has no such key: a missing key answers `<scope>.<key>`. */
function textOf(translate: TranslateInScope, scope: string, key: string): string | undefined {
  const text = translate(scope, key);
  return text === `${scope}.${key}` ? undefined : text;
}

/**
 * One label of a block's field in the administrator's language, from the bundle of the module that
 * owns the block (issue #3712): the block's own, `<stem>.fields.<field>.label`, then the one the
 * module's blocks share, `blocks.fields.<field>.label`. `key` is the part after the stem; the
 * choices of a field are `fields.<field>.options.<value>`, and those of a yes/no field are the same
 * two words in every block, `blocks.fields.yes` and `blocks.fields.no`. `undefined` where the bundle
 * has neither: the label the module declares stays.
 */
export function blockFieldText(
  component: Pick<DocumentBuilderComponent, 'ownerModule' | 'labelKey'>,
  key: string,
  translate: TranslateInScope,
): string | undefined {
  const { ownerModule, labelKey } = component;
  const own = labelKey?.endsWith('.label')
    ? textOf(translate, ownerModule, `${labelKey.slice(0, -'.label'.length)}.${key}`)
    : undefined;
  if (own !== undefined) return own;
  const answer = /\.options\.(true|false)$/.exec(key)?.[1];
  return textOf(translate, ownerModule, answer === undefined ? `blocks.${key}` : `blocks.fields.${answer === 'true' ? 'yes' : 'no'}`);
}

/** A block of the served descriptor as the canvas edits it, its fields named in the administrator's language. */
export function documentBlockConfig(
  component: DocumentBuilderComponent,
  editor: DocumentBlockEditorConfig,
  label: string,
  translate: TranslateInScope,
): ComponentConfig {
  const fields = Object.fromEntries(
    Object.entries(component.fields).map(([key, field]) => [key, field.type === 'color' ? { type: 'text' as const, label: field.label } : field]),
  ) as Parameters<typeof editorConfigFromDescriptor>[0]['fields'];
  const config = editorConfigFromDescriptor({ fields, defaultProps: component.defaultProps }, editor) as ComponentConfig;
  // Colour fields the descriptor declares get the picker unless the editor brought its own.
  const puckFields = { ...(config.fields ?? {}) } as Record<string, Field>;
  for (const [key, field] of Object.entries(component.fields)) {
    if (field.type === 'color' && !(editor.fields && key in editor.fields)) puckFields[key] = puckField(field);
  }
  return withTranslatedFields(
    component.name,
    { ...config, label, fields: puckFields } as ComponentConfig,
    (_name, key) => blockFieldText(component, key, translate),
    (key) => textOf(translate, 'core', `pageBuilder.sharedFields.${key}`),
  );
}
