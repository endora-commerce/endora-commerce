import { describe, expect, it } from 'vitest';
import {
  createEmailBlockRequestSchema,
  createEmailTemplateRequestSchema,
  emailBlockDetailSchema,
  emailEmbedPreviewQuerySchema,
  emailEmbedPreviewSchema,
  emailTemplateDetailSchema,
  emailVariableDescriptorSchema,
} from '../src/transactional-emails.js';

// Issue #560 — a template variable's sample value per language lives in the
// declaring module's bundle, named by a key the way a palette label is.
describe('emailVariableDescriptorSchema — sampleValueKey', () => {
  const variable = { key: 'statusLabel', label: 'Status', sampleValue: 'Awaiting verification' };

  it('accepts a sampleValueKey beside the English sampleValue', () => {
    const parsed = emailVariableDescriptorSchema.parse({
      ...variable,
      sampleValueKey: 'emails.newOrgRegistration.sample.statusLabel',
    });
    expect(parsed.sampleValueKey).toBe('emails.newOrgRegistration.sample.statusLabel');
    expect(emailVariableDescriptorSchema.parse(variable).sampleValueKey).toBeUndefined();
  });

  it('rejects a sampleValueKey that is not a translation key', () => {
    for (const sampleValueKey of ['.leading', 'trailing.', 'Camel.foo', 'a..b', '', 'has space']) {
      expect(() => emailVariableDescriptorSchema.parse({ ...variable, sampleValueKey })).toThrow();
    }
  });
});

// Issue #3776 — the server picks the languages a new block or template starts in, and a
// block's or template's detail says which languages it may be written in.
describe('e-mail blocks and templates — the languages they may be written in', () => {
  it.each([
    ['block', createEmailBlockRequestSchema],
    ['template', createEmailTemplateRequestSchema],
  ] as const)('a new %s may leave its languages to the server, and may still name them', (_kind, schema) => {
    expect(schema.parse({ code: 'footer', name: 'Footer' }).languages).toBeUndefined();
    expect(schema.parse({ code: 'footer', name: 'Footer', languages: ['de-DE'] }).languages).toEqual(['de-DE']);
    expect(() => schema.parse({ code: 'footer', name: 'Footer', languages: [] })).toThrow();
  });

  const detail = {
    id: 'b1',
    code: 'footer',
    name: 'Footer',
    active: true,
    isSystem: false,
    scope: 'global',
    languages: ['en-US', 'pl-PL'],
    version: 1,
    description: null,
    content: {},
    salesChannelIds: [],
  };

  it.each([
    ['block', emailBlockDetailSchema],
    ['template', emailTemplateDetailSchema],
  ] as const)('a %s detail carries the languages it may be written in', (_kind, schema) => {
    const parsed = schema.parse({ ...detail, editableLanguages: ['en-US', 'pl-PL', 'de-DE'] });
    expect(parsed.editableLanguages).toEqual(['en-US', 'pl-PL', 'de-DE']);
    expect(() => schema.parse(detail)).toThrow();
  });
});

// Issue #3776 — the editor's preview asks for the embeds a send would draw, and is told the
// language each is drawn in.
describe('the embeds an e-mail preview draws', () => {
  it('are asked for in a language, on an optional channel, with an optional safety net', () => {
    expect(emailEmbedPreviewQuerySchema.parse({ language: 'de-DE' })).toEqual({ language: 'de-DE' });
    expect(() => emailEmbedPreviewQuerySchema.parse({})).toThrow();
    expect(() => emailEmbedPreviewQuerySchema.parse({ language: 'de-DE', salesChannelId: 'web' })).toThrow();
  });

  it('carry the language each is drawn in', () => {
    const tree = { root: { props: {} }, content: [] };
    const parsed = emailEmbedPreviewSchema.parse({
      blocks: { footer: { content: tree, language: 'pl-PL' } },
      templates: {},
    });
    expect(parsed.blocks['footer']?.language).toBe('pl-PL');
    expect(() => emailEmbedPreviewSchema.parse({ blocks: { footer: { content: tree } }, templates: {} })).toThrow();
  });
});
