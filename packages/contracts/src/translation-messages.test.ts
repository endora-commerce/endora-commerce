// The message-format toolkit (specs/206-module-translation-overrides/
// contracts/message-format.md, WP-1 T001–T004). Every case below is a
// sentence of that contract; the section is named beside each block.

import { describe, expect, it } from 'vitest';
import {
  formatPlain,
  hasMessageTags,
  isPluralGroup,
  isSourcePluralGroup,
  type MessageNode,
  parseMessage,
  type ParsedMessage,
  pluralCategoryOf,
  pluralGroupsOf,
  renderHtml,
  renderPlain,
  requiredCategories,
  resolvePluralGroup,
  selectForm,
  splitPluralKey,
  tagMultisetsEqual,
  type TranslationFinding,
  translationShapeOf,
  validateOverride,
  type ValidateOverrideInput,
} from './translation-messages.js';
import { TranslationLanguageSchema, translationLanguageOf } from './platform-language.js';

function parsed(text: string, mode: 'default' | 'override' = 'default'): ParsedMessage {
  const result = parseMessage(text, { mode });
  if (!result.ok) throw new Error(`expected "${text}" to parse, got ${result.error.code}`);
  return result.message;
}

function codes(findings: readonly TranslationFinding[]): string[] {
  return findings.map((finding) => finding.code).sort();
}

// ---------------------------------------------------------------------------
// § 1 — parseMessage
// ---------------------------------------------------------------------------

describe('parseMessage — placeholders (§ 1)', () => {
  it('collects every {name} placeholder and keeps the text around it', () => {
    const message = parsed('Hello {name}, you have {count} items');
    expect([...message.placeholders].sort()).toEqual(['count', 'name']);
    expect(message.nodes).toEqual<MessageNode[]>([
      { kind: 'text', text: 'Hello ' },
      { kind: 'placeholder', name: 'name' },
      { kind: 'text', text: ', you have ' },
      { kind: 'placeholder', name: 'count' },
      { kind: 'text', text: ' items' },
    ]);
  });

  it('treats a brace that does not close a \\w+ name as literal text', () => {
    const message = parsed('a {not a name} b {} c {open');
    expect(message.placeholders.size).toBe(0);
    expect(renderPlain(message.nodes)).toBe('a {not a name} b {} c {open');
  });

  it('accepts a message with no tokens', () => {
    const message = parsed('Plain text.');
    expect(message.nodes).toEqual([{ kind: 'text', text: 'Plain text.' }]);
    expect(message.tags.size).toBe(0);
  });
});

describe('parseMessage — tags (§ 1)', () => {
  it.each([
    ['<b>bold</b>', 'b'],
    ['<i>em</i>', 'i'],
    ['<link>here</link>', 'link'],
    ['<link:terms>terms</link:terms>', 'link:terms'],
    ['<link:privacyPolicy2>p</link:privacyPolicy2>', 'link:privacyPolicy2'],
  ])('parses %s as the tag %s', (text, tag) => {
    const message = parsed(text);
    expect([...message.tags.entries()]).toEqual([[tag, 1]]);
    expect(message.nodes).toHaveLength(1);
    expect(message.nodes[0]).toMatchObject({ kind: 'tag', tag });
  });

  it('nests tags and keeps placeholders inside them', () => {
    const message = parsed('Read <link:terms>the <b>{doc}</b> terms</link:terms> and <i>x</i>');
    expect([...message.placeholders]).toEqual(['doc']);
    expect(Object.fromEntries(message.tags)).toEqual({ 'link:terms': 1, b: 1, i: 1 });
    expect(message.nodes[1]).toEqual<MessageNode>({
      kind: 'tag',
      tag: 'link:terms',
      children: [
        { kind: 'text', text: 'the ' },
        { kind: 'tag', tag: 'b', children: [{ kind: 'placeholder', name: 'doc' }] },
        { kind: 'text', text: ' terms' },
      ],
    });
  });

  it('counts repeated tags in the multiset', () => {
    const message = parsed('<b>a</b> <b>b</b> <link:x>c</link:x> <link:y>d</link:y>');
    expect(Object.fromEntries(message.tags)).toEqual({ b: 2, 'link:x': 1, 'link:y': 1 });
  });

  it.each([
    ['unclosed', '<b>bold'],
    ['stray close', 'bold</b>'],
    ['crossed', '<b><i>x</b></i>'],
    ['wrong named close', '<link:a>x</link:b>'],
    ['unnamed close for a named link', '<link:a>x</link>'],
  ])('refuses %s tags with TAG_MALFORMED in both modes', (_label, text) => {
    for (const mode of ['default', 'override'] as const) {
      const result = parseMessage(text, { mode });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('TAG_MALFORMED');
    }
  });

  it.each([
    '<link>a <link:b>b</link:b></link>',
    '<link:a><i><link>x</link></i></link:a>',
  ])('refuses a link inside a link: %s', (text) => {
    const result = parseMessage(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('TAG_MALFORMED');
  });

  it('keeps a literal < in a default', () => {
    for (const text of ['a < b', 'x <3', 'Total <= 5', '<div>not a tag</div>', '<bold>y']) {
      const message = parsed(text, 'default');
      expect(message.tags.size).toBe(0);
      expect(renderPlain(message.nodes)).toBe(text);
    }
  });

  it.each([
    '<div>x</div>',
    '<B>x</B>',
    '<b class="x">y</b>',
    '<br/>',
    '<b/>',
    '<!-- note -->',
    '</div>',
    '<link:Terms>x</link:Terms>',
    '<link:>x</link:>',
    '<script>alert(1)</script>',
  ])('refuses an HTML-like token in an override: %s', (text) => {
    const result = parseMessage(text, { mode: 'override' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('MARKUP_NOT_ALLOWED');
  });

  it('still admits a < that starts no tag-like token in an override', () => {
    const message = parsed('1 < 2 and 3 <= 4 and < b', 'override');
    expect(renderPlain(message.nodes)).toBe('1 < 2 and 3 <= 4 and < b');
  });
});

describe('tagMultisetsEqual', () => {
  it('ignores order and position', () => {
    expect(tagMultisetsEqual(parsed('<b>a</b> <i>b</i>').tags, parsed('<i>b</i> x <b>a</b>').tags)).toBe(true);
  });
  it('compares counts and names', () => {
    expect(tagMultisetsEqual(parsed('<b>a</b> <b>b</b>').tags, parsed('<b>a b</b>').tags)).toBe(false);
    expect(tagMultisetsEqual(parsed('<link:a>a</link:a>').tags, parsed('<link:b>a</link:b>').tags)).toBe(false);
    expect(tagMultisetsEqual(parsed('plain').tags, parsed('plain too').tags)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// § 2 — plural groups
// ---------------------------------------------------------------------------

describe('requiredCategories (§ 2)', () => {
  it.each([
    ['en', ['one', 'other']],
    ['pl', ['one', 'few', 'many', 'other']],
    ['ja', ['other']],
    ['ar', ['zero', 'one', 'two', 'few', 'many', 'other']],
  ])('%s requires %j, in canonical order', (language, expected) => {
    expect(requiredCategories(language)).toEqual(expected);
  });

  it.each(['qaa', 'zz', 'not a language'])('an unknown language %s requires other only', (language) => {
    expect(requiredCategories(language)).toEqual(['other']);
  });
});

describe('splitPluralKey and pluralGroupsOf (§ 2)', () => {
  it('splits a key on its CLDR category suffix', () => {
    expect(splitPluralKey('minicart.item_count.one')).toEqual({ base: 'minicart.item_count', category: 'one' });
    expect(splitPluralKey('minicart.item_count.other')).toEqual({ base: 'minicart.item_count', category: 'other' });
    expect(splitPluralKey('minicart.item_count_one')).toBeNull();
    expect(splitPluralKey('other')).toBeNull();
    expect(splitPluralKey('a.showAll')).toBeNull();
  });

  it('groups flat entries by base key: other plus at least one other category', () => {
    const groups = pluralGroupsOf({
      'a.one': '1 a',
      'a.other': '{count} a',
      'b': 'plain',
      'c.few': 'c few',
      'kind.other': 'a document',
      'kind.invoice': 'an invoice',
      'scope.one': 'One address',
      'scope.all': 'All addresses',
    });
    expect(Object.fromEntries(groups)).toEqual({ a: { one: '1 a', other: '{count} a' } });
  });

  it('a lone .other is an ordinary message, as is a category sibling without .other', () => {
    expect(isPluralGroup({ other: 'Other' })).toBe(false);
    expect(isPluralGroup({ one: 'One address' })).toBe(false);
    expect(isPluralGroup({ one: '1', few: 'few' })).toBe(false);
    expect(isPluralGroup({ one: '1', other: 'n' })).toBe(true);
    expect(isPluralGroup({ zero: '0', other: 'n' })).toBe(true);
  });

  it('takes the shape from the English source group, never from the target language', () => {
    const english = { 'kind.other': 'a document', 'items.one': '{count} item', 'items.other': '{count} items' };
    expect(translationShapeOf(english, 'kind')).toBe('message');
    expect(translationShapeOf(english, 'items')).toBe('plural');
    expect(translationShapeOf(english, 'kind.other')).toBe('message');
    expect(translationShapeOf({ 'x.one': '1', 'x.other': 'n' }, 'missing')).toBe('message');
  });
});

// ---------------------------------------------------------------------------
// § 3 — selection and group-wise fallback (T002)
// ---------------------------------------------------------------------------

describe('selectForm (§ 3)', () => {
  const pl = { one: '{count} pozycja', few: '{count} pozycje', many: '{count} pozycji', other: '{count} pozycji' };

  it('selects the CLDR category of the count under the language rules', () => {
    expect(pluralCategoryOf(1, 'pl')).toBe('one');
    expect(pluralCategoryOf(3, 'pl')).toBe('few');
    expect(pluralCategoryOf(5, 'pl')).toBe('many');
    expect(pluralCategoryOf(1.5, 'pl')).toBe('other');
    expect(selectForm(pl, 22, 'pl')).toBe('{count} pozycje');
    expect(selectForm(pl, 25, 'pl')).toBe('{count} pozycji');
  });

  it('falls to other when the group lacks the selected category', () => {
    expect(selectForm({ other: 'items' }, 1, 'en')).toBe('items');
    expect(selectForm({ one: 'one', other: 'many' }, 5, 'pl')).toBe('many');
  });

  it('uses other for a language without plural rules, never the default locale', () => {
    expect(pluralCategoryOf(1, 'qaa')).toBe('other');
    expect(selectForm({ one: 'one', other: 'other' }, 1, 'qaa')).toBe('other');
  });
});

describe('resolvePluralGroup — group-wise fallback (§ 3, FR-015)', () => {
  const groups: Record<string, Record<string, string> | undefined> = {
    en: { one: '{count} item', other: '{count} items' },
    pl: { one: '{count} pozycja', few: '{count} pozycje', many: '{count} pozycji', other: '{count} pozycji' },
    ar: { one: 'ar-one' }, // no `other`: not a group in this language
  };
  const lookup = (language: string) => groups[language];

  it('takes the first language in the chain that has the group and selects with its rules', () => {
    expect(resolvePluralGroup(['pl', 'en'], lookup, 5)).toEqual({
      language: 'pl',
      category: 'many',
      text: '{count} pozycji',
    });
  });

  it('falls back to English as a whole and selects with English rules', () => {
    // Under Arabic rules 2 is `two`, 3 is `few`; English rules give `other`.
    expect(resolvePluralGroup(['ar', 'en'], lookup, 2)).toEqual({ language: 'en', category: 'other', text: '{count} items' });
    expect(resolvePluralGroup(['ar', 'en'], lookup, 1)).toEqual({ language: 'en', category: 'one', text: '{count} item' });
    expect(resolvePluralGroup(['de', 'en'], lookup, 3)).toEqual({ language: 'en', category: 'other', text: '{count} items' });
  });

  it('never mixes forms across languages', () => {
    const partial = (language: string) =>
      language === 'pl' ? { one: 'pl-one', other: 'pl-other' } : groups[language];
    // Polish 5 is `many`; the Polish group lacks it, so Polish `other` — not English.
    expect(resolvePluralGroup(['pl', 'en'], partial, 5)).toEqual({ language: 'pl', category: 'other', text: 'pl-other' });
  });

  it('answers undefined when no language in the chain has the group', () => {
    expect(resolvePluralGroup(['de', 'fr'], lookup, 1)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// § 4 — validateOverride (T001)
// ---------------------------------------------------------------------------

function messageInput(text: string, reference: string | readonly string[], language = 'en'): ValidateOverrideInput {
  const references = typeof reference === 'string' ? [reference] : reference;
  return {
    language,
    shape: 'message',
    forms: { other: text },
    reference: references.map((other, index) => ({ language: index === 0 ? 'en' : language, forms: { other } })),
  };
}

describe('validateOverride — messages (§ 4)', () => {
  it('accepts a clean rewording', () => {
    expect(validateOverride(messageInput('Hi {name}', 'Hello {name}'))).toEqual({ errors: [], warnings: [] });
  });

  it('PLACEHOLDER_UNKNOWN for a placeholder no reference offers', () => {
    const result = validateOverride(messageInput('Hi {nmae}', 'Hello {name}'));
    expect(codes(result.errors)).toEqual(['PLACEHOLDER_UNKNOWN']);
    expect(result.errors[0]).toMatchObject({ severity: 'error', form: 'other', placeholder: 'nmae' });
  });

  it('offers the union of placeholders across the shipped references', () => {
    const result = validateOverride(messageInput('{a} {b}', ['{a} only', '{b} only'], 'pl'));
    expect(result.errors).toEqual([]);
  });

  it('does not offer count to a plain message', () => {
    expect(codes(validateOverride(messageInput('{count} x', 'x')).errors)).toEqual(['PLACEHOLDER_UNKNOWN']);
  });

  it('EMPTY for an empty form', () => {
    expect(codes(validateOverride(messageInput('', 'Hello')).errors)).toEqual(['EMPTY']);
  });

  it('TOO_LONG above 2,000 characters, counted as characters', () => {
    expect(codes(validateOverride(messageInput('a'.repeat(2001), 'a'.repeat(1500))).errors)).toEqual(['TOO_LONG']);
    expect(validateOverride(messageInput('a'.repeat(2000), 'a'.repeat(1500))).errors).toEqual([]);
    // 2,000 astral characters are 4,000 UTF-16 units and still within the limit.
    expect(validateOverride(messageInput('😀'.repeat(2000), '😀'.repeat(1500))).errors).toEqual([]);
  });

  it('MARKUP_NOT_ALLOWED for an HTML tag, even when the reference is plain', () => {
    expect(codes(validateOverride(messageInput('<script>x</script>', 'Hello')).errors)).toEqual(['MARKUP_NOT_ALLOWED']);
    expect(codes(validateOverride(messageInput('<b class="a">x</b>', '<b>x</b>')).errors)).toEqual(['MARKUP_NOT_ALLOWED']);
  });

  it('TAG_MALFORMED for unbalanced, crossed or link-in-link tags', () => {
    expect(codes(validateOverride(messageInput('<b>x', '<b>x</b>')).errors)).toEqual(['TAG_MALFORMED']);
    expect(codes(validateOverride(messageInput('<b><i>x</b></i>', '<b><i>x</i></b>')).errors)).toEqual(['TAG_MALFORMED']);
    expect(
      codes(validateOverride(messageInput('<link:a><link:b>x</link:b></link:a>', '<link:a>x</link:a> <link:b>y</link:b>')).errors),
    ).toEqual(['TAG_MALFORMED']);
  });

  it('TAG_SET_MISMATCH when the tag multiset differs; order and position are free', () => {
    const reference = 'Read <link:terms>terms</link:terms> and <b>now</b>';
    expect(validateOverride(messageInput('<b>Teraz</b> przeczytaj <link:terms>regulamin</link:terms>', reference)).errors).toEqual([]);
    expect(codes(validateOverride(messageInput('Przeczytaj <link:terms>regulamin</link:terms>', reference)).errors)).toEqual([
      'TAG_SET_MISMATCH',
    ]);
    expect(codes(validateOverride(messageInput('<b>x</b> <b>y</b> <link:terms>t</link:terms>', reference)).errors)).toEqual([
      'TAG_SET_MISMATCH',
    ]);
    // A plain default admits no tag at all.
    expect(codes(validateOverride(messageInput('<b>Hello</b>', 'Hello')).errors)).toEqual(['TAG_SET_MISMATCH']);
  });

  it('PLURAL_FORM_UNEXPECTED for a message carrying a form other than other', () => {
    const result = validateOverride({ ...messageInput('Hello', 'Hello'), forms: { other: 'Hello', one: 'Hi' } });
    expect(codes(result.errors)).toEqual(['PLURAL_FORM_UNEXPECTED']);
  });

  it('PLACEHOLDER_OMITTED warns when a reference placeholder is unused', () => {
    const result = validateOverride(messageInput('Hi there', 'Hello {name}'));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'PLACEHOLDER_OMITTED', severity: 'warning', placeholder: 'name' })]);
  });

  it('LONGER_THAN_DEFAULT warns above twice the reference length', () => {
    expect(codes(validateOverride(messageInput('abcdefghijk', 'abcde')).warnings)).toEqual(['LONGER_THAN_DEFAULT']);
    expect(validateOverride(messageInput('abcdefghij', 'abcde')).warnings).toEqual([]);
  });

  it('LINE_BREAK_ADDED warns for a line break in a one-line reference only', () => {
    expect(codes(validateOverride(messageInput('a\nb', 'ab')).warnings)).toEqual(['LINE_BREAK_ADDED']);
    expect(validateOverride(messageInput('a\nb', 'a\nc')).warnings).toEqual([]);
  });

  it('validates against English alone for a language no module ships', () => {
    const result = validateOverride({
      language: 'de',
      shape: 'message',
      forms: { other: 'Hallo {name}' },
      reference: [{ language: 'en', forms: { other: 'Hello {name}' } }],
    });
    expect(result).toEqual({ errors: [], warnings: [] });
  });
});

function pluralInput(language: string, forms: Record<string, string>): ValidateOverrideInput {
  return {
    language,
    shape: 'plural',
    forms,
    reference: [{ language: 'en', forms: { one: '{count} item', other: '{count} items' } }],
  };
}

describe('validateOverride — shape from the source group (§ 2)', () => {
  const english = { 'kind.other': 'a document', 'items.one': '{count} item', 'items.other': '{count} items' };

  it('an enum label ending in .other is a message: an en override needs no one form', () => {
    const result = validateOverride({
      language: 'en',
      shape: translationShapeOf(english, 'kind'),
      forms: { other: 'a file' },
      reference: [{ language: 'en', forms: { other: english['kind.other'] } }],
    });
    expect(result).toEqual({ errors: [], warnings: [] });
  });

  it('isSourcePluralGroup reads the source bundle for one base', () => {
    expect(isSourcePluralGroup(english, 'items')).toBe(true);
    expect(isSourcePluralGroup(english, 'kind')).toBe(false);
    expect(isSourcePluralGroup(english, 'missing')).toBe(false);
  });

  it('validateOverride applies the source rule even when told plural', () => {
    // A caller that classified `kind.other` by suffix alone still gets a message.
    const result = validateOverride({
      language: 'en',
      shape: 'plural',
      forms: { other: 'a file' },
      reference: [{ language: 'en', forms: { other: english['kind.other'] } }],
    });
    expect(result).toEqual({ errors: [], warnings: [] });
  });

  it('a real group still requires the target language categories', () => {
    const result = validateOverride({
      language: 'pl',
      shape: translationShapeOf(english, 'items'),
      forms: { one: '{count} pozycja', other: '{count} pozycji' },
      reference: [{ language: 'en', forms: { one: english['items.one'], other: english['items.other'] } }],
    });
    expect(result.errors.map((f) => [f.code, f.form])).toEqual([
      ['PLURAL_FORM_MISSING', 'few'],
      ['PLURAL_FORM_MISSING', 'many'],
    ]);
  });
});

describe('validateOverride — plural groups (§ 4)', () => {
  it('pl requires one, few, many and other', () => {
    const ok = pluralInput('pl', { one: 'Jedna pozycja', few: '{count} pozycje', many: '{count} pozycji', other: '{count} pozycji' });
    // `count` omitted in `one` is silent.
    expect(validateOverride(ok)).toEqual({ errors: [], warnings: [] });
    const missing = validateOverride(pluralInput('pl', { one: '{count} pozycja', other: '{count} pozycji' }));
    expect(missing.errors.map((f) => [f.code, f.form])).toEqual([
      ['PLURAL_FORM_MISSING', 'few'],
      ['PLURAL_FORM_MISSING', 'many'],
    ]);
  });

  it('en requires one and other; few is unexpected', () => {
    expect(validateOverride(pluralInput('en', { one: '{count} thing', other: '{count} things' })).errors).toEqual([]);
    const result = validateOverride(pluralInput('en', { one: '1', few: '{count}', other: '{count}' }));
    expect(result.errors.map((f) => [f.code, f.form])).toEqual([['PLURAL_FORM_UNEXPECTED', 'few']]);
  });

  it('ja requires other only', () => {
    expect(validateOverride(pluralInput('ja', { other: '{count} 個' })).errors).toEqual([]);
    expect(codes(validateOverride(pluralInput('ja', { one: '1 個', other: '{count} 個' })).errors)).toEqual([
      'PLURAL_FORM_UNEXPECTED',
    ]);
  });

  it('ar requires all six categories', () => {
    const six = { zero: '0', one: '1', two: '2', few: '{count}', many: '{count}', other: '{count}' };
    expect(validateOverride(pluralInput('ar', six)).errors).toEqual([]);
    const { two: _two, ...five } = six;
    expect(validateOverride(pluralInput('ar', five)).errors.map((f) => [f.code, f.form])).toEqual([
      ['PLURAL_FORM_MISSING', 'two'],
    ]);
  });

  it('an unknown language requires other only', () => {
    expect(validateOverride(pluralInput('qaa', { other: '{count} x' })).errors).toEqual([]);
    expect(codes(validateOverride(pluralInput('qaa', { one: 'x', other: '{count} x' })).errors)).toEqual([
      'PLURAL_FORM_UNEXPECTED',
    ]);
  });

  it('offers count to every form of a group, and warns when a non-one form omits it', () => {
    const result = validateOverride(pluralInput('en', { one: 'One thing', other: 'Several things' }));
    expect(result.errors).toEqual([]);
    expect(result.warnings.map((f) => [f.code, f.form, f.placeholder])).toEqual([['PLACEHOLDER_OMITTED', 'other', 'count']]);
  });

  it('reports each finding against its form', () => {
    const result = validateOverride(pluralInput('en', { one: '', other: '{cnt} things' }));
    expect(result.errors.map((f) => [f.code, f.form])).toEqual([
      ['EMPTY', 'one'],
      ['PLACEHOLDER_UNKNOWN', 'other'],
    ]);
  });

  it('compares tags per form, in any order', () => {
    const input: ValidateOverrideInput = {
      language: 'pl',
      shape: 'plural',
      forms: {
        one: '<b>Jedna</b> pozycja',
        few: '<b>{count}</b> pozycje',
        many: '{count} pozycji',
        other: '<b>{count}</b> pozycji',
      },
      reference: [{ language: 'en', forms: { one: '<b>{count}</b> item', other: '<b>{count}</b> items' } }],
    };
    expect(validateOverride(input).errors.map((f) => [f.code, f.form])).toEqual([['TAG_SET_MISMATCH', 'many']]);
  });
});

// ---------------------------------------------------------------------------
// § 5 — translation language (T004)
// ---------------------------------------------------------------------------

describe('TranslationLanguageSchema and translationLanguageOf (§ 5, FR-007, FR-014)', () => {
  it('accepts a lower-case primary subtag of two or three letters', () => {
    for (const value of ['en', 'pl', 'de', 'ja', 'fil']) expect(TranslationLanguageSchema.parse(value)).toBe(value);
  });

  it('refuses a region, upper case, or anything longer', () => {
    for (const value of ['de-AT', 'EN', 'e', 'engl', '', 'pt_BR']) {
      expect(TranslationLanguageSchema.safeParse(value).success).toBe(false);
    }
  });

  it('maps a tag to its lower-cased primary subtag', () => {
    expect(translationLanguageOf('de-AT')).toBe('de');
    expect(translationLanguageOf('pt_BR')).toBe('pt');
    expect(translationLanguageOf('EN')).toBe('en');
    expect(translationLanguageOf('ja')).toBe('ja');
  });

  it('answers null for a value with no usable primary subtag', () => {
    expect(translationLanguageOf('')).toBeNull();
    expect(translationLanguageOf(null)).toBeNull();
    expect(translationLanguageOf(undefined)).toBeNull();
    expect(translationLanguageOf('x-private')).toBeNull();
    expect(translationLanguageOf('*')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// § 6 — rendering (T003)
// ---------------------------------------------------------------------------

describe('renderPlain (§ 6)', () => {
  it('drops the tags and keeps their text', () => {
    const message = parsed('Read <link:terms>the <b>terms</b></link:terms> <i>now</i>, {name}');
    expect(renderPlain(message.nodes, { name: 'Ann' })).toBe('Read the terms now, Ann');
  });

  it('leaves a missing value visible and never re-scans a value', () => {
    const message = parsed('{a} and {b}');
    expect(renderPlain(message.nodes, { a: '{b}' })).toBe('{b} and {b}');
    expect(renderPlain(message.nodes, { a: 1, b: '<b>x</b>' })).toBe('1 and <b>x</b>');
  });

  it('writes a link as "text (url)" in mail mode, and text only without its address', () => {
    const message = parsed('See <link:terms>terms</link:terms> and <link>help</link>.');
    expect(renderPlain(message.nodes, {}, { links: { terms: 'https://shop.example/terms' } })).toBe(
      'See terms (https://shop.example/terms) and help.',
    );
    expect(renderPlain(message.nodes, {}, { links: { link: 'https://h.example' } })).toBe(
      'See terms and help (https://h.example).',
    );
  });
});

describe('renderHtml (§ 6, FR-034, FR-039)', () => {
  it('writes strong, em and a itself', () => {
    const message = parsed('<b>Bold</b> <i>em</i> <link:terms>terms</link:terms>');
    expect(renderHtml(message.nodes, {}, { terms: 'https://shop.example/terms' })).toBe(
      '<strong>Bold</strong> <em>em</em> <a href="https://shop.example/terms">terms</a>',
    );
  });

  it('escapes text, values and the href', () => {
    const message = parsed('a < b & "c" \'d\' <b>{v}</b> <link>x</link>');
    expect(renderHtml(message.nodes, { v: '<img src=x onerror=alert(1)>' }, { link: 'https://x.example/?a=1&b="2"><script>' })).toBe(
      'a &lt; b &amp; &quot;c&quot; &#39;d&#39; <strong>&lt;img src=x onerror=alert(1)&gt;</strong> ' +
        '<a href="https://x.example/?a=1&amp;b=&quot;2&quot;&gt;&lt;script&gt;">x</a>',
    );
  });

  it('renders a link without a supplied address as its text only', () => {
    expect(renderHtml(parsed('See <link:terms>terms</link:terms>').nodes, {}, {})).toBe('See terms');
  });

  it('never emits a tag taken from the message text', () => {
    // A default may carry HTML-like literal text; it renders escaped, never as markup.
    const message = parsed('<div onclick="x">hi</div> <b>ok</b>', 'default');
    const html = renderHtml(message.nodes, {}, {});
    expect(html).toBe('&lt;div onclick=&quot;x&quot;&gt;hi&lt;/div&gt; <strong>ok</strong>');
    const emitted = html.match(/<\/?[a-z]+/g) ?? [];
    expect(new Set(emitted)).toEqual(new Set(['<strong', '</strong']));
  });
});

describe('hasMessageTags', () => {
  it('is true only for a message with a valid tag', () => {
    expect(hasMessageTags('<b>x</b>')).toBe(true);
    expect(hasMessageTags('a < b <div>')).toBe(false);
    expect(hasMessageTags('<b>unclosed')).toBe(false);
    expect(hasMessageTags('{count} items')).toBe(false);
  });
});

describe('formatPlain', () => {
  it('parses, fills and strips tags in one call', () => {
    expect(formatPlain('<b>{count}</b> items', { count: 3 })).toBe('3 items');
  });

  it('falls back to placeholder substitution on a malformed default', () => {
    expect(formatPlain('<b>{count} items', { count: 3 })).toBe('<b>3 items');
  });

  it('keeps today\'s interpolate behaviour without params', () => {
    expect(formatPlain('Hello {name}')).toBe('Hello {name}');
  });
});

describe('placeholder values are own properties only', () => {
  const nodesOf = (text: string) => {
    const parsed = parseMessage(text);
    if (!parsed.ok) throw new Error('fixture does not parse');
    return parsed.message.nodes;
  };

  it('formatPlain leaves a placeholder named after an Object.prototype member as written', () => {
    expect(formatPlain('Hi {constructor}', {})).toBe('Hi {constructor}');
    expect(formatPlain('Hi {toString}', {})).toBe('Hi {toString}');
    expect(formatPlain('Hi {name}', { name: 'Ada' })).toBe('Hi Ada');
  });

  it('renderPlain and renderHtml leave such a placeholder as written', () => {
    const nodes = nodesOf('Hi <b>{constructor}</b> {toString}');
    expect(renderPlain(nodes, {})).toBe('Hi {constructor} {toString}');
    expect(renderHtml(nodes, {}, {})).toBe('Hi <strong>{constructor}</strong> {toString}');
  });
});

describe('validateOverride — a form past the length limit is not parsed', () => {
  it('reports TOO_LONG once and nothing that parsing would add', () => {
    const text = `${'<b>'.repeat(1_000)}${'x'.repeat(5_000)}{unknown}`;
    const result = validateOverride({
      language: 'en',
      shape: 'message',
      forms: { other: text },
      reference: [{ language: 'en', forms: { other: 'Hello' } }],
    });
    expect(result.errors).toEqual([{ code: 'TOO_LONG', severity: 'error', form: 'other' }]);
  });

  it('answers a 5 MB form quickly', () => {
    const text = '<b>{x}</b>'.repeat(500_000);
    const started = performance.now();
    validateOverride({
      language: 'en',
      shape: 'message',
      forms: { other: text },
      reference: [{ language: 'en', forms: { other: 'Hello' } }],
    });
    expect(performance.now() - started).toBeLessThan(500);
  });
});
