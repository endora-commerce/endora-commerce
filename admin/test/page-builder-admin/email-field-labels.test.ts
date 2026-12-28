import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ComponentConfig } from '@puckeditor/core';
import { defaultEmailBuilderConfig } from '@endora-commerce/email-components';
import { sharedFieldLabel } from '@endora-commerce/page-builder-core';
import { describe, expect, it } from 'vitest';
import { withEmailFieldLabels } from '../../../packages/page-builder-admin/src/email/email-field-labels';
import type { DeclaredEmailBlock } from '../../../packages/page-builder-admin/src/email/email-block-editor-config';

/** Issue #3198 — every label of a field inside a built-in e-mail block is in the admin's language. */

type Bundle = Record<string, string>;
const core = (language: 'en' | 'pl'): Bundle =>
  JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/_i18n/i18n/${language}.json`), 'utf8')) as Bundle;

const translator = (bundles: Record<string, Bundle>) => (scope: string, key: string): string =>
  bundles[scope]?.[key] ?? `${scope}.${key}`;

interface AnyField {
  type: string;
  label?: string;
  options?: Array<{ label: string; value: unknown }>;
  arrayFields?: Record<string, AnyField>;
  getItemSummary?: (item: unknown, index?: number) => string;
}
const fieldsOf = (config: ComponentConfig | undefined): Record<string, AnyField> =>
  (config?.fields ?? {}) as unknown as Record<string, AnyField>;

/** Names that read the same in every language. */
const NOT_WORDS = /^(H[123]|Facebook|Instagram|LinkedIn|X|YouTube|TikTok)$/;

const components = (defaultEmailBuilderConfig.components ?? {}) as Record<string, ComponentConfig>;

/** Every label drawn, by its path; a shared field's (*Name*) is translated under its own key. */
function labelsOf(config: ComponentConfig | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (fields: Record<string, AnyField>, base: string): void => {
    for (const [name, field] of Object.entries(fields)) {
      if (field.type === 'slot') continue;
      out.set(`${base}${name}`, field.label ?? '');
      for (const option of field.options ?? []) out.set(`${base}${name}=${String(option.value)}`, option.label);
      if (field.arrayFields) walk(field.arrayFields, `${base}${name}.`);
    }
  };
  walk(fieldsOf(config), '');
  return out;
}

describe('the field labels of the e-mail blocks', () => {
  const marked = Object.fromEntries(Object.entries(core('pl')).map(([key, text]) => [key, `«${text}»`]));
  const translated = withEmailFieldLabels(components, [], translator({ core: marked }));

  it.each(Object.keys(components))('%s has a key for each', (name) => {
    const english = [...labelsOf(translated[name])].filter(([, label]) => !label.startsWith('«') && !NOT_WORDS.test(label));
    expect(english).toEqual([]);
  });

  it('reads the English of the config in English', () => {
    const inEnglish = withEmailFieldLabels(components, [], translator({ core: core('en') }));
    const own: Array<[string, string]> = [];
    for (const [name, config] of Object.entries(components)) {
      const labels = labelsOf(inEnglish[name]);
      for (const [path, label] of labelsOf(config)) if (labels.get(path) !== label) own.push([`${name} ${path}`, labels.get(path) ?? '']);
    }
    // The three whose field the editor draws itself, under a name of its own.
    expect(own).toEqual([
      ['transactional_emails.EmailRichText content', 'Content'],
      ['transactional_emails.EmailInsertBlock code', 'Block'],
      ['transactional_emails.EmailInsertTemplate code', 'Template'],
    ]);
  });

  it('reads as asked in Polish', () => {
    const polish = withEmailFieldLabels(components, [], translator({ core: core('pl') }));
    const row = labelsOf(polish['transactional_emails.EmailRow']);
    expect(row.get('gap')).toBe('Odstęp między kolumnami (px)');
    expect(row.get('verticalAlign')).toBe('Wyrównanie w pionie');
    expect(labelsOf(polish['transactional_emails.EmailButton']).get('align=left')).toBe('Do lewej');
  });

  it('numbers an item with no text of its own in the admin’s language', () => {
    const polish = withEmailFieldLabels(components, [], translator({ core: core('pl') }));
    const { columns, tableRows } = fieldsOf(polish['transactional_emails.EmailTable']);
    expect(columns?.getItemSummary?.({ label: '' }, 1)).toBe('Kolumna 2');
    expect(columns?.getItemSummary?.({ label: 'Cena' }, 1)).toBe('Cena');
    expect(tableRows?.getItemSummary?.({ cells: [{ value: 'a' }, { value: 'b' }] }, 0)).toBe('a | b');
  });

  it('reads a module’s own block in its bundle, and never in the built-in blocks’ keys', () => {
    const own = { 'returns.EmailNote': { fields: { align: { type: 'text', label: 'Align' }, note: { type: 'text', label: 'Note' } } } };
    const declared = [{ name: 'returns.EmailNote', ownerModule: 'returns', labelKey: 'blocks.emailNote.label' }];
    const result = withEmailFieldLabels(
      own as unknown as Record<string, ComponentConfig>,
      declared as unknown as DeclaredEmailBlock[],
      translator({ core: core('pl'), returns: { 'blocks.emailNote.fields.note.label': 'Notatka' } }),
    );
    expect(Object.fromEntries(labelsOf(result['returns.EmailNote']))).toEqual({ align: 'Align', note: 'Notatka' });
  });

  it('keeps the shared marker of the *Name* field out of the block’s own keys', () => {
    const name = fieldsOf(components['transactional_emails.EmailRow'])['editorName'];
    expect(sharedFieldLabel(name)?.key).toBe('editorName');
  });
});
