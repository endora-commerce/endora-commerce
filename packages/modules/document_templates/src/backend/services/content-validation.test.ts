import { describe, expect, it } from 'vitest';
import { validateTree, type PaletteFacts } from './content-validation.js';

/**
 * T015 — save-time validation of the Line items table
 * (`specs/153-quote-request-pdf-template/contracts/document-collections.md` §3.1, FR-043).
 */

const TABLE = 'document_templates.ItemsTable';
const facts = (over: Partial<PaletteFacts> = {}): PaletteFacts => ({
  palette: new Set([TABLE, 'document_templates.Text']),
  isDeclared: (name) => name === TABLE || name.startsWith('document_templates.'),
  languages: null,
  collections: ['lines'],
  ...over,
});
const tree = (content: unknown[]) => ({ root: { props: {} }, content });
const table = (props: Record<string, unknown>) => ({ type: TABLE, props: { id: 't', columns: [{ id: 'c1', field: 'productName' }], ...props } });

function refusal(fn: () => unknown): { code: string; details: Record<string, unknown> } {
  try {
    fn();
  } catch (error) {
    return error as { code: string; details: Record<string, unknown> };
  }
  throw new Error('expected a refusal');
}

describe('validateTree — the Line items table (153)', () => {
  it('accepts valid settings, an unknown field path included (FR-037)', () => {
    expect(() => validateTree(tree([table({ columns: [{ id: 'c1', field: 'attributes.gone' }] })]), facts())).not.toThrow();
  });

  it('refuses invalid settings with the path of the setting and the block', () => {
    const error = refusal(() =>
      validateTree(tree([{ type: 'document_templates.Text', props: {} }, table({ columns: [{ id: 'c1', field: 'a.b.c' }] })]), facts()),
    );
    expect(error.code).toBe('DOCUMENT_TEMPLATE_INVALID');
    expect(error.details).toMatchObject({ path: 'content.1.props.columns.0.field', blockName: TABLE });
  });

  it('names the limit when one is broken', () => {
    const columns = Array.from({ length: 17 }, (_, i) => ({ id: `c${i}`, field: 'x' }));
    const error = refusal(() => validateTree(tree([table({ columns })]), facts()));
    expect(error.details).toMatchObject({ path: 'content.0.props.columns', blockName: TABLE, limit: 'maxColumns', max: 16 });
  });

  it('issue #3418 — names the limit of the entries under a column’s value', () => {
    const under = Array.from({ length: 9 }, () => ({ field: 'x' }));
    const error = refusal(() => validateTree(tree([table({ columns: [{ id: 'c1', field: 'x', under }] })]), facts()));
    expect(error.details).toMatchObject({ path: 'content.0.props.columns.0.under', limit: 'maxDetailEntries', max: 8 });
  });

  it('refuses a collection the type does not declare', () => {
    const error = refusal(() => validateTree(tree([table({ collection: 'other' })]), facts()));
    expect(error.details).toMatchObject({ path: 'content.0.props.collection', collection: 'other', blockName: TABLE });
  });

  it('refuses the table by name in a type that declares no collection (152 FR-019)', () => {
    const error = refusal(() =>
      validateTree(tree([table({})]), facts({ palette: new Set(['document_templates.Text']), collections: [] })),
    );
    expect(error.details).toMatchObject({ path: 'content.0', blockName: TABLE });
  });
});

describe('validateTree — the table’s Grouping setting (159 FR-041, FR-045)', () => {
  it.each<[string, unknown]>([
    ['never configured (null)', null],
    ['the document’s groups', { by: 'sections', otherItemsLabel: 'Rest', showItemCount: false }],
    ['no grouping', { by: 'none' }],
    ['153 by field, saved before the feature', { field: 'attributes.brand', emptyLabel: '', subtotalField: null, subtotalLabel: '' }],
    ['by field', { by: 'field', field: 'attributes.brand' }],
  ])('accepts %s', (_label, grouping) => {
    expect(() => validateTree(tree([table({ grouping })]), facts())).not.toThrow();
  });

  it('accepts a table saved before the feature with no grouping key at all', () => {
    expect(() => validateTree(tree([table({})]), facts())).not.toThrow();
  });

  it('refuses an Other items heading over the limit, naming the setting', () => {
    const error = refusal(() =>
      validateTree(tree([table({ grouping: { by: 'sections', otherItemsLabel: 'x'.repeat(101) } })]), facts()),
    );
    expect(error.code).toBe('DOCUMENT_TEMPLATE_INVALID');
    expect(error.details).toMatchObject({ path: 'content.0.props.grouping.otherItemsLabel', blockName: TABLE });
  });

  it('refuses an unknown grouping mode at the setting', () => {
    const error = refusal(() => validateTree(tree([table({ grouping: { by: 'brand' } })]), facts()));
    expect(error.details).toMatchObject({ path: 'content.0.props.grouping', blockName: TABLE });
  });
});

describe('validateTree — a number outside the values its field takes (#3240)', () => {
  const page = (props: Record<string, unknown>) => ({ root: { props }, content: [] });

  it.each([
    ['marginTop', 401, 0, 144],
    ['marginLeft', -1, 0, 144],
    ['baseFontSize', 5, 6, 18],
  ])('names the page setting %s and its values', (field, value, min, max) => {
    const error = refusal(() => validateTree(page({ [field]: value }), facts()));
    expect(error.details).toEqual({ code: 'value_out_of_range', path: `root.props.${field}`, field, min, max });
  });

  it('names the Line items table’s setting, with the block', () => {
    const error = refusal(() => validateTree(tree([table({ fontSize: 40 })]), facts()));
    expect(error.details).toEqual({ code: 'value_out_of_range', path: 'content.0.props.fontSize', blockName: TABLE, field: 'fontSize', min: 6, max: 14 });
  });

  it('says so of nothing else: a value that is no number, a text that is too long', () => {
    for (const props of [{ marginTop: 'wide' }, { headerText: 'x'.repeat(501) }]) {
      expect(refusal(() => validateTree(page(props), facts())).details).not.toHaveProperty('code');
    }
  });
});

describe('validateTree — images come from the assets library', () => {
  const LOGO = 'invoices.InvoiceLogo';
  const logoFacts = facts({ palette: new Set([LOGO, 'document_templates.Text']) });
  const logo = (props: Record<string, unknown>) => ({ type: LOGO, props: { id: 'l', ...props } });

  it('refuses an image given as a web address, naming the block and the field', () => {
    for (const src of ['https://cdn.example.com/logo.png', 'http://169.254.169.254/latest/meta-data/', ' HTTP://intranet/logo.png']) {
      const error = refusal(() => validateTree(tree([{ type: 'document_templates.Text', props: {} }, logo({ imageSource: 'url', src })]), logoFacts));
      expect(error.code, src).toBe('DOCUMENT_TEMPLATE_INVALID');
      expect(error.details, src).toMatchObject({ code: 'image_not_from_library', path: 'content.1.props.src', blockName: LOGO });
    }
  });

  it('accepts a library image, whose src is the library file address the editor previews', () => {
    const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    expect(() =>
      validateTree(tree([logo({ imageSource: 'library', assetId: id, src: `http://localhost:3001/assets/file/${id}` })]), logoFacts),
    ).not.toThrow();
  });

  it('accepts an empty image and an inline data image', () => {
    expect(() => validateTree(tree([logo({ src: '' }), logo({ src: 'data:image/png;base64,iVBORw0KGgo=' })]), logoFacts)).not.toThrow();
  });
});
