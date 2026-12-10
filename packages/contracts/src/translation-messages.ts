// The message format of every translatable string — parser, override
// validator, CLDR plural selection and renderers (spec 206, WP-1).
//
// The single statement of the format is
// `specs/206-module-translation-overrides/contracts/message-format.md`; this
// file implements it once, as pure functions with no dependency, so the
// backend, `@endora-commerce/admin-kit` and the storefront run the same
// parser and the same validator. Zod shapes of the HTTP surface live beside
// it in `translation-overrides.ts`.
//
// No function here produces markup from message text. `renderHtml` writes
// `<strong>`, `<em>` and `<a>` itself; every text node, every value and every
// address it is handed is escaped.

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

/** A named link, `<link:terms>` — the name is the key into the caller's `links`. */
export type MessageLinkTag = `link:${string}`;

/** `b`, `i`, `link`, or `link:NAME` (contract § 1). */
export type MessageTagName = 'b' | 'i' | 'link' | MessageLinkTag;

export type MessageNode =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'placeholder'; readonly name: string }
  | { readonly kind: 'tag'; readonly tag: MessageTagName; readonly children: readonly MessageNode[] };

export type MessageNodes = readonly MessageNode[];

export type MessageValues = Readonly<Record<string, string | number>>;

export interface ParsedMessage {
  readonly nodes: MessageNodes;
  readonly placeholders: ReadonlySet<string>;
  /** Opening-tag counts — the message's tag multiset. */
  readonly tags: ReadonlyMap<MessageTagName, number>;
}

export type MessageParseErrorCode = 'MARKUP_NOT_ALLOWED' | 'TAG_MALFORMED';

export interface MessageParseError {
  readonly code: MessageParseErrorCode;
  /** UTF-16 offset of the offending token. */
  readonly offset: number;
  readonly token: string;
}

export type ParseMessageResult =
  | { readonly ok: true; readonly message: ParsedMessage }
  | { readonly ok: false; readonly error: MessageParseError };

/**
 * `default` — a module's shipped text: a `<` that does not start a valid tag
 * token is literal text. `override` — an operator's or an overlay's text, and
 * the bundle check: a `<` followed by a letter, `/` or `!` that is not a valid
 * tag token is refused as `MARKUP_NOT_ALLOWED`, so a stray HTML tag never passes.
 */
export type MessageParseMode = 'default' | 'override';

const TAG_TOKEN = /^<(\/?)(b|i|link(?::([a-z][a-zA-Z0-9]*))?)>/;
const HTML_LIKE = /^<[A-Za-z/!]/;
const PLACEHOLDER_TOKEN = /^\{(\w+)\}/;
const HTML_LIKE_EXTENT = /^<[^<>]*>?/;

function isLinkTag(tag: MessageTagName): boolean {
  return tag === 'link' || tag.startsWith('link:');
}

/** The key a link tag reads from the caller's `links`: `link` → `link`, `link:terms` → `terms`. */
export function linkNameOf(tag: 'link' | MessageLinkTag): string {
  return tag === 'link' ? 'link' : tag.slice('link:'.length);
}

interface OpenFrame {
  readonly tag: MessageTagName;
  readonly offset: number;
  readonly token: string;
  readonly children: MessageNode[];
}

/** Parse a message into nodes, its placeholders and its tag multiset (contract § 1). */
export function parseMessage(text: string, options: { readonly mode?: MessageParseMode } = {}): ParseMessageResult {
  const mode = options.mode ?? 'default';
  const placeholders = new Set<string>();
  const tags = new Map<MessageTagName, number>();
  const root: MessageNode[] = [];
  const stack: OpenFrame[] = [];
  let buffer = '';

  const current = (): MessageNode[] => stack.at(-1)?.children ?? root;
  const flush = (): void => {
    if (buffer !== '') current().push({ kind: 'text', text: buffer });
    buffer = '';
  };
  const fail = (code: MessageParseErrorCode, offset: number, token: string): ParseMessageResult => ({
    ok: false,
    error: { code, offset, token },
  });

  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '{') {
      const match = PLACEHOLDER_TOKEN.exec(text.slice(index));
      if (match) {
        flush();
        const name = match[1]!;
        placeholders.add(name);
        current().push({ kind: 'placeholder', name });
        index += match[0].length;
        continue;
      }
    } else if (char === '<') {
      const rest = text.slice(index);
      const match = TAG_TOKEN.exec(rest);
      if (match) {
        const token = match[0];
        const tag = match[2] as MessageTagName;
        if (match[1] === '') {
          if (isLinkTag(tag) && stack.some((frame) => isLinkTag(frame.tag))) {
            return fail('TAG_MALFORMED', index, token);
          }
          flush();
          stack.push({ tag, offset: index, token, children: [] });
          tags.set(tag, (tags.get(tag) ?? 0) + 1);
        } else {
          const open = stack.at(-1);
          if (open === undefined || open.tag !== tag) return fail('TAG_MALFORMED', index, token);
          flush();
          stack.pop();
          current().push({ kind: 'tag', tag, children: open.children });
        }
        index += token.length;
        continue;
      }
      if (mode === 'override' && HTML_LIKE.test(rest)) {
        return fail('MARKUP_NOT_ALLOWED', index, HTML_LIKE_EXTENT.exec(rest)![0]);
      }
    }
    buffer += char;
    index += 1;
  }

  const unclosed = stack.at(-1);
  if (unclosed !== undefined) return fail('TAG_MALFORMED', unclosed.offset, unclosed.token);
  flush();
  return { ok: true, message: { nodes: root, placeholders, tags } };
}

/** Two tag multisets hold the same names the same number of times; order is irrelevant. */
export function tagMultisetsEqual(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [tag, count] of a) if (b.get(tag) !== count) return false;
  return true;
}

/** Whether a message contains at least one valid tag. */
export function hasMessageTags(text: string): boolean {
  const result = parseMessage(text);
  return result.ok && result.message.tags.size > 0;
}

// ---------------------------------------------------------------------------
// Plural groups (contract § 2, § 3)
// ---------------------------------------------------------------------------

/** CLDR plural categories, in their canonical order. */
export const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;
export type PluralCategory = (typeof PLURAL_CATEGORIES)[number];

/** The forms of a plural group, or of a message as `{ other }`. */
export type PluralForms = Readonly<Partial<Record<PluralCategory, string>>>;

function isPluralCategory(value: string): value is PluralCategory {
  return (PLURAL_CATEGORIES as readonly string[]).includes(value);
}

function pluralRulesFor(language: string): Intl.PluralRules | undefined {
  try {
    if (Intl.PluralRules.supportedLocalesOf([language]).length === 0) return undefined;
    return new Intl.PluralRules(language);
  } catch {
    // Not a well-formed language tag: no rules, `other` only.
    return undefined;
  }
}

/**
 * The categories a language requires of a plural group — CLDR's for a language
 * `Intl` knows, else `other` alone. Canonical order.
 */
export function requiredCategories(language: string): PluralCategory[] {
  const rules = pluralRulesFor(language);
  if (rules === undefined) return ['other'];
  const used = new Set<string>(rules.resolvedOptions().pluralCategories);
  return PLURAL_CATEGORIES.filter((category) => used.has(category));
}

/**
 * The CLDR category of `count` under `language`'s rules. A language without
 * rules answers `other` — never the rules of the process's default locale.
 */
export function pluralCategoryOf(count: number, language: string): PluralCategory {
  const category = pluralRulesFor(language)?.select(count);
  return category !== undefined && isPluralCategory(category) ? category : 'other';
}

/** The form of `group` for `count` under `language`'s rules, or its `other` form. */
export function selectForm(group: PluralForms, count: number, language: string): string | undefined {
  return group[pluralCategoryOf(count, language)] ?? group.other;
}

/** `K.one` → `{ base: 'K', category: 'one' }`; a key without a category suffix → `null`. */
export function splitPluralKey(key: string): { base: string; category: PluralCategory } | null {
  const dot = key.lastIndexOf('.');
  if (dot <= 0) return null;
  const suffix = key.slice(dot + 1);
  return isPluralCategory(suffix) ? { base: key.slice(0, dot), category: suffix } : null;
}

/**
 * Whether suffixed entries form a plural group: `other` and at least one other
 * CLDR category (contract § 2). A lone `K.other` — an enum label such as
 * `kind.other`, looked up as `kind.${value}` — is an ordinary message, and so
 * is a lone `K.one` without `K.other`.
 */
export function isPluralGroup(forms: PluralForms): boolean {
  return forms.other !== undefined && PLURAL_CATEGORIES.some((c) => c !== 'other' && forms[c] !== undefined);
}

/**
 * The plural groups of a flat bundle, by base key — only sets that pass
 * {@link isPluralGroup}. Called on the **English source** bundle, it decides a
 * key's shape for every language (see {@link translationShapeOf}).
 */
export function pluralGroupsOf(entries: Readonly<Record<string, string>>): Map<string, PluralForms> {
  const candidates = new Map<string, Partial<Record<PluralCategory, string>>>();
  for (const [key, text] of Object.entries(entries)) {
    const split = splitPluralKey(key);
    if (split === null) continue;
    let forms = candidates.get(split.base);
    if (forms === undefined) {
      forms = {};
      candidates.set(split.base, forms);
    }
    forms[split.category] = text;
  }
  const groups = new Map<string, PluralForms>();
  for (const [base, forms] of candidates) if (isPluralGroup(forms)) groups.set(base, forms);
  return groups;
}

/**
 * The shape of `key` — `plural` when the English source bundle holds it as a
 * group base, else `message`. Plural requirements of an override in any
 * language follow from this, never from the target language's own keys.
 */
export function translationShapeOf(englishSource: Readonly<Record<string, string>>, key: string): TranslationShape {
  return isSourcePluralGroup(englishSource, key) ? 'plural' : 'message';
}

/**
 * Whether `base` is a plural group in a flat source bundle: `base.other` and
 * at least one other CLDR category sibling (the {@link isPluralGroup} rule).
 */
export function isSourcePluralGroup(bundle: Readonly<Record<string, string>>, base: string): boolean {
  const forms: Partial<Record<PluralCategory, string>> = {};
  for (const category of PLURAL_CATEGORIES) {
    const text = bundle[`${base}.${category}`];
    if (text !== undefined) forms[category] = text;
  }
  return isPluralGroup(forms);
}

export interface ResolvedPluralForm {
  /** The language whose group answered — and whose rules selected the form. */
  readonly language: string;
  readonly category: PluralCategory;
  readonly text: string;
}

/**
 * Group-wise fallback (contract § 3, FR-015): the first language in `chain`
 * whose group has `other` answers, and its own rules select the form. Forms
 * are never mixed across languages. `lookup` returns a language's merged
 * forms of the group (every layer of the caller's resolver), or `undefined`.
 */
export function resolvePluralGroup(
  chain: readonly string[],
  lookup: (language: string) => PluralForms | undefined,
  count: number,
): ResolvedPluralForm | undefined {
  for (const language of chain) {
    const group = lookup(language);
    if (group?.other === undefined) continue;
    const selected = pluralCategoryOf(count, language);
    const category: PluralCategory = group[selected] !== undefined ? selected : 'other';
    return { language, category, text: group[category]! };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Validation of an override (contract § 4)
// ---------------------------------------------------------------------------

export const TRANSLATION_FINDING_CODES = [
  'PLACEHOLDER_UNKNOWN',
  'PLURAL_FORM_MISSING',
  'PLURAL_FORM_UNEXPECTED',
  'MARKUP_NOT_ALLOWED',
  'TAG_MALFORMED',
  'TAG_SET_MISMATCH',
  'EMPTY',
  'TOO_LONG',
  'PLACEHOLDER_OMITTED',
  'LONGER_THAN_DEFAULT',
  'LINE_BREAK_ADDED',
] as const;
export type TranslationFindingCode = (typeof TRANSLATION_FINDING_CODES)[number];

export type TranslationFindingSeverity = 'error' | 'warning';

export interface TranslationFinding {
  readonly code: TranslationFindingCode;
  readonly severity: TranslationFindingSeverity;
  /** The form the finding is about (`other` for a message). */
  readonly form?: string;
  readonly placeholder?: string;
  readonly tag?: string;
}

/** The longest form an override may hold, in characters (code points). */
export const TRANSLATION_FORM_MAX_CHARACTERS = 2000;

export type TranslationShape = 'message' | 'plural';

export interface TranslationReference {
  readonly language: string;
  /** `{ other }` for a message; the group's forms for a plural group. */
  readonly forms: PluralForms;
}

export interface ValidateOverrideInput {
  /** The target translation language. */
  readonly language: string;
  /** The key's shape in the English source — {@link translationShapeOf}. */
  readonly shape: TranslationShape;
  /** `{ other }` for a message; one entry per category for a group. */
  readonly forms: Readonly<Record<string, string>>;
  /**
   * The key's shipped defaults: English and, if shipped, the target language
   * — or English alone for a language no module ships.
   */
  readonly reference: readonly TranslationReference[];
}

export interface ValidateOverrideResult {
  readonly errors: TranslationFinding[];
  readonly warnings: TranslationFinding[];
}

const PLACEHOLDER_SCAN = /\{(\w+)\}/g;

interface ParsedReferenceForm {
  readonly text: string;
  readonly placeholders: ReadonlySet<string>;
  readonly tags: ReadonlyMap<string, number>;
}

function parseReferenceForm(text: string): ParsedReferenceForm {
  const result = parseMessage(text);
  if (result.ok) return { text, placeholders: result.message.placeholders, tags: result.message.tags };
  // A malformed default is the bundle check's to refuse; here it still offers its placeholders.
  return { text, placeholders: new Set([...text.matchAll(PLACEHOLDER_SCAN)].map((m) => m[1]!)), tags: new Map() };
}

/** The reference form an override form is compared with: the same category, else `other`. */
function referenceFormFor(reference: readonly TranslationReference[], form: string): ParsedReferenceForm | undefined {
  const category = isPluralCategory(form) ? form : 'other';
  for (const candidate of reference) {
    const text = candidate.forms[category];
    if (text !== undefined) return parseReferenceForm(text);
  }
  for (const candidate of reference) {
    const text = candidate.forms.other;
    if (text !== undefined) return parseReferenceForm(text);
  }
  return undefined;
}

function characterLength(text: string): number {
  let length = 0;
  for (const _ of text) length += 1;
  return length;
}

/** Validate an operator's or an overlay's override against its key's defaults (contract § 4). */
export function validateOverride(input: ValidateOverrideInput): ValidateOverrideResult {
  const errors: TranslationFinding[] = [];
  const warnings: TranslationFinding[] = [];

  // The reference's placeholders: the union over every shipped language and form.
  const expected = new Set<string>();
  for (const candidate of input.reference) {
    for (const text of Object.values(candidate.forms)) {
      if (text !== undefined) for (const name of parseReferenceForm(text).placeholders) expected.add(name);
    }
  }
  // Plural only when the source says so: the English reference (or the first,
  // when no English one is given) must itself be a group (contract § 2). A
  // caller that classified a lone `kind.other` by its suffix gets a message.
  const source = input.reference.find((candidate) => candidate.language === 'en') ?? input.reference[0];
  const plural = input.shape === 'plural' && source !== undefined && isPluralGroup(source.forms);

  // A plural group always offers `count`, whether or not its default uses it.
  const offered = new Set(expected);
  if (plural) offered.add('count');

  const required: readonly string[] = plural ? requiredCategories(input.language) : ['other'];
  const submitted = Object.keys(input.forms);

  // Shape findings first, in canonical category order.
  for (const category of required) {
    if (!Object.hasOwn(input.forms, category)) {
      errors.push({ code: 'PLURAL_FORM_MISSING', severity: 'error', form: category });
    }
  }
  const order = (form: string): number => {
    const position = (PLURAL_CATEGORIES as readonly string[]).indexOf(form);
    return position === -1 ? PLURAL_CATEGORIES.length : position;
  };
  const forms = [...submitted].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  for (const form of forms) {
    if (!required.includes(form)) errors.push({ code: 'PLURAL_FORM_UNEXPECTED', severity: 'error', form });
  }

  for (const form of forms) {
    if (!required.includes(form)) continue;
    const text = input.forms[form]!;
    if (text === '') {
      errors.push({ code: 'EMPTY', severity: 'error', form });
      continue;
    }
    const length = characterLength(text);
    if (length > TRANSLATION_FORM_MAX_CHARACTERS) {
      // Nothing parsing would add is worth reading a form that is refused anyway.
      errors.push({ code: 'TOO_LONG', severity: 'error', form });
      continue;
    }

    const parsed = parseMessage(text, { mode: 'override' });
    if (!parsed.ok) {
      errors.push({ code: parsed.error.code, severity: 'error', form, tag: parsed.error.token });
      continue;
    }
    const { placeholders, tags } = parsed.message;
    for (const name of placeholders) {
      if (!offered.has(name)) errors.push({ code: 'PLACEHOLDER_UNKNOWN', severity: 'error', form, placeholder: name });
    }

    const reference = referenceFormFor(input.reference, form);
    const referenceTags = reference?.tags ?? new Map<string, number>();
    if (!tagMultisetsEqual(tags, referenceTags)) {
      errors.push({ code: 'TAG_SET_MISMATCH', severity: 'error', form });
    }

    for (const name of expected) {
      if (placeholders.has(name)) continue;
      // Silent for `count` in a `one` form: Polish `one` often reads "Jeden produkt".
      if (name === 'count' && form === 'one') continue;
      warnings.push({ code: 'PLACEHOLDER_OMITTED', severity: 'warning', form, placeholder: name });
    }
    if (reference !== undefined) {
      if (length > 2 * characterLength(reference.text)) {
        warnings.push({ code: 'LONGER_THAN_DEFAULT', severity: 'warning', form });
      }
      if (/[\r\n]/.test(text) && !/[\r\n]/.test(reference.text)) {
        warnings.push({ code: 'LINE_BREAK_ADDED', severity: 'warning', form });
      }
    }
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------------------
// Rendering (contract § 6)
// ---------------------------------------------------------------------------

/**
 * Walk a parsed message with the caller's element constructors — the shared
 * half of every renderer, including the React adapters `tRich` builds on.
 * A placeholder with no value stays visible as `{name}`; a value is inserted
 * as it is and never re-scanned.
 */
export interface MessageRenderer<T> {
  text(text: string): T;
  strong(children: T[]): T;
  em(children: T[]): T;
  /** `name` is {@link linkNameOf} the tag. */
  link(name: string, children: T[]): T;
}

export function renderMessageNodes<T>(nodes: MessageNodes, values: MessageValues | undefined, renderer: MessageRenderer<T>): T[] {
  return nodes.map((node) => {
    switch (node.kind) {
      case 'text':
        return renderer.text(node.text);
      case 'placeholder': {
        const value = valueOf(values, node.name);
        return renderer.text(value ?? `{${node.name}}`);
      }
      case 'tag': {
        const children = renderMessageNodes(node.children, values, renderer);
        if (node.tag === 'b') return renderer.strong(children);
        if (node.tag === 'i') return renderer.em(children);
        return renderer.link(linkNameOf(node.tag), children);
      }
    }
  });
}

export interface RenderPlainOptions {
  /** Mail text part: a link with a supplied address renders as `text (url)`. */
  readonly links?: Readonly<Record<string, string>>;
}

/** Plain text: tags dropped, their text kept (contract § 6). */
export function renderPlain(nodes: MessageNodes, values?: MessageValues, options: RenderPlainOptions = {}): string {
  const join = (children: string[]): string => children.join('');
  return renderMessageNodes<string>(nodes, values, {
    text: (text) => text,
    strong: join,
    em: join,
    link: (name, children) => {
      const url = options.links?.[name];
      return url === undefined ? join(children) : `${join(children)} (${url})`;
    },
  }).join('');
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]!);
}

/**
 * E-mail HTML: `<strong>`, `<em>` and `<a href>` written here; every text
 * node, value and address escaped. A link with no supplied address renders
 * its text only. No tag is ever taken from the message text.
 */
export function renderHtml(
  nodes: MessageNodes,
  values?: MessageValues,
  links: Readonly<Record<string, string>> = {},
): string {
  const join = (children: string[]): string => children.join('');
  return renderMessageNodes<string>(nodes, values, {
    text: escapeHtml,
    strong: (children) => `<strong>${join(children)}</strong>`,
    em: (children) => `<em>${join(children)}</em>`,
    link: (name, children) => {
      const url = links[name];
      return url === undefined ? join(children) : `<a href="${escapeHtml(url)}">${join(children)}</a>`;
    },
  }).join('');
}

/**
 * Parse a shipped text and render it as plain text — what a plain `t()`
 * answers. A text that does not parse (a malformed default the bundle check
 * would refuse) degrades to placeholder substitution over the raw text, which
 * is the behaviour of the `interpolate` helpers this replaces.
 */
export function formatPlain(text: string, values?: MessageValues): string {
  const result = parseMessage(text);
  if (result.ok) return renderPlain(result.message.nodes, values);
  if (values === undefined) return text;
  return text.replace(PLACEHOLDER_SCAN, (token, name: string) => valueOf(values, name) ?? token);
}

/**
 * A placeholder's value, read from the caller's own properties only: a
 * `{constructor}` or `{toString}` with no such value given stays as written
 * instead of rendering an inherited member of `Object.prototype`.
 */
function valueOf(values: MessageValues | undefined, name: string): string | undefined {
  if (values === undefined || !Object.hasOwn(values, name)) return undefined;
  const value = values[name];
  return value != null ? String(value) : undefined;
}
