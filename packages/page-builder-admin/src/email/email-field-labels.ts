import type { ComponentConfig } from '@puckeditor/core';
import { defaultEmailBuilderConfig } from '@endora-commerce/email-components';
import { withTranslatedFields } from '@endora-commerce/page-builder-core';
import type { DeclaredEmailBlock } from './email-block-editor-config.js';

type TranslateInScope = (scope: string, key: string) => string;

/** `undefined` where `scope` has no such key: a missing key answers `<scope>.<key>`. */
function textOf(translate: TranslateInScope, scope: string, key: string): string | undefined {
  const text = translate(scope, key);
  return text === `${scope}.${key}` ? undefined : text;
}

/**
 * The `core` keys of one label of a built-in e-mail block, most specific first: the block's own
 * (`pageBuilder.emailFields.EmailColumn.width.label`), then the one every block shares
 * (`pageBuilder.emailFields.width.label`). `key` is the label's path in the block's fields,
 * `fields.columns.fields.label.label`; the `fields` between its names are left out. The answers
 * of a yes/no field are the same two words in every block.
 */
export function emailFieldLabelKeys(name: string, key: string): [string, string] {
  const path = key.replace(/(^|\.)fields\./g, '$1');
  if (/\.options\.(true|false)$/.test(path)) {
    const word = `pageBuilder.emailFields.${path.endsWith('true') ? 'yes' : 'no'}`;
    return [word, word];
  }
  const block = name.slice(name.lastIndexOf('.') + 1);
  return [`pageBuilder.emailFields.${block}.${path}`, `pageBuilder.emailFields.${path}`];
}

/**
 * The e-mail blocks with their field and option labels in the admin's language (#3198). A module's
 * block is read in its own bundle, under the stem of its `labelKey`, as in the page editor; a
 * built-in one in `core` too. A label with no key keeps the config's English.
 */
export function withEmailFieldLabels(
  components: Readonly<Record<string, ComponentConfig>>,
  declared: readonly DeclaredEmailBlock[],
  translate: TranslateInScope,
): Record<string, ComponentConfig> {
  const byName = new Map(declared.map((entry) => [entry.name, entry]));
  const builtIn = defaultEmailBuilderConfig.components ?? {};
  const fieldLabel = (name: string, key: string): string | undefined => {
    const entry = byName.get(name);
    const own = entry?.labelKey?.endsWith('.label')
      ? textOf(translate, entry.ownerModule, `${entry.labelKey.slice(0, -'.label'.length)}.${key}`)
      : undefined;
    if (own !== undefined || !Object.hasOwn(builtIn, name)) return own;
    const [ofBlock, shared] = emailFieldLabelKeys(name, key);
    return textOf(translate, 'core', ofBlock) ?? textOf(translate, 'core', shared);
  };
  const sharedLabel = (key: string): string | undefined => textOf(translate, 'core', `pageBuilder.sharedFields.${key}`);
  return Object.fromEntries(
    Object.entries(components).map(([name, config]) => [
      name,
      withTranslatedFields(name, config, fieldLabel, sharedLabel),
    ]),
  );
}
