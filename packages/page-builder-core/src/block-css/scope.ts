/**
 * Per-block custom CSS — the render half (`specs/195-page-builder-styling-gaps/`
 * FR-002 – FR-004, FR-006, research R-02 / R-03, contracts/block-custom-css.md).
 *
 * The editor writes the body of a style rule whose element is the block's outer
 * box. At render the text is never rewritten: it is wrapped as
 *
 *     @scope ([data-pb-css="<hash>"]) { :scope { <text> } }
 *
 * `@scope` is what confines it — a selector's subject must be inside the scope
 * root's subtree, so not even a sibling combinator (`& + p`) reaches outside the
 * block — and native nesting inside `:scope { }` gives bare declarations to the
 * block and accepts nested rules and conditional at-rules. The key is a hash of
 * the text, not the block's id, so the same snippet pasted into another block
 * renders the same rule there.
 *
 * This file has no dependency: it ships in the browser bundle (the storefront
 * renders blocks in a client component). The save path parses the text with
 * postcss (`./validate.ts`, behind the backend-only `./block-css` subpath); this
 * lexer re-checks what is lexical at render, because the render must not trust
 * the database: leaving the `<style>` element (`<`), escaping the `:scope { }`
 * braces, and the names that load a resource or register a document-global name.
 * A backslash is refused outright, so no CSS escape can spell a forbidden name.
 */

/** The longest custom CSS a block may carry, in UTF-16 code units. */
export const BLOCK_CSS_MAX_LENGTH = 4000;

/** The at-rules custom CSS may nest; every other at-rule is refused. */
export const BLOCK_CSS_ALLOWED_AT_RULES: ReadonlySet<string> = new Set(['media', 'supports', 'container', 'scope']);

/**
 * Functions that load a resource — `image()` (CSS Images 4) takes a URL string — or
 * paint another element of the page (`element()`, `-moz-element()`); and
 * (`expression`) run script in legacy engines.
 */
export const BLOCK_CSS_RESOURCE_FUNCTIONS: readonly string[] = [
  'url',
  'image-set',
  '-webkit-image-set',
  'src',
  'image',
  'element',
  '-moz-element',
];
export const BLOCK_CSS_SCRIPT_FUNCTIONS: readonly string[] = ['expression'];
/** Properties that bind script in legacy engines. */
export const BLOCK_CSS_SCRIPT_PROPERTIES: readonly string[] = ['behavior', '-moz-binding'];

/** The name of the attribute the block's wrapper carries; the scope root. */
export const BLOCK_CSS_ATTRIBUTE = 'data-pb-css';

const FUNCTION_PATTERN = new RegExp(
  `(?:^|[^a-z0-9_-])(?:${[...BLOCK_CSS_RESOURCE_FUNCTIONS, ...BLOCK_CSS_SCRIPT_FUNCTIONS].map(escapeRegExp).join('|')})\\s*\\(`,
);
const PROPERTY_PATTERN = new RegExp(`(?:^|[;{\\s])(?:${BLOCK_CSS_SCRIPT_PROPERTIES.map(escapeRegExp).join('|')})\\s*:`);
const AT_RULE_PATTERN = /@(-?[a-z][a-z0-9-]*)/g;
/**
 * A fixed box leaves the block and can cover the whole window (review of #2176).
 * `sticky` and `absolute` stay in the page's layout and are kept; that an
 * absolute box is placed against an ancestor outside the block is an accepted
 * risk (spec.md, R-3: editors are trusted with presentation).
 */
export const BLOCK_CSS_FIXED_POSITION_PATTERN = /(?:^|[;{\s])position\s*:\s*fixed(?![a-z0-9_-])/;

/** Why `text` may not be rendered, as the save path reports it; `null` when it may. */
export type BlockCssLexicalProblem = {
  reason: 'syntax' | 'at-rule' | 'resource' | 'script' | 'overlay' | 'character' | 'length';
  construct: string;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** FNV-1a over the UTF-16 code units, as eight lowercase hex digits — the same on the server and in the browser. */
export function blockCssHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * The text outside strings and comments, lower-cased — comments become a space
 * (they separate tokens in CSS) and strings an empty pair of quotes — or `null`
 * when the braces do not balance or a string or comment is left open.
 */
function lexicalSkeleton(text: string): string | null {
  let out = '';
  let depth = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2);
      if (end === -1) return null;
      out += ' ';
      index = end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = text.indexOf(char, index + 1);
      if (end === -1) return null;
      // A newline ends a CSS string as an error; the parser would refuse it on save.
      if (text.slice(index + 1, end).includes('\n')) return null;
      out += '""';
      index = end + 1;
      continue;
    }
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth < 0) return null;
    }
    out += char;
    index += 1;
  }
  return depth === 0 ? out.toLowerCase() : null;
}

/**
 * The first lexical rule `text` breaks, or `null` when it may be rendered. The
 * render calls it on every block, and the save path calls it too, after its
 * parse, so nothing is stored that the render would drop (review of #2176).
 */
export function blockCssLexicalProblem(text: string): BlockCssLexicalProblem | null {
  if (text.length > BLOCK_CSS_MAX_LENGTH) return { reason: 'length', construct: String(BLOCK_CSS_MAX_LENGTH) };
  if (text.includes('<')) return { reason: 'character', construct: '<' };
  if (text.includes('\\')) return { reason: 'character', construct: '\\' };
  const skeleton = lexicalSkeleton(text);
  if (skeleton === null) return { reason: 'syntax', construct: 'an unbalanced brace, or an unterminated string or comment' };
  const fn = FUNCTION_PATTERN.exec(skeleton);
  if (fn) {
    const name = fn[0].replace(/^[^a-z-]*/, '').replace(/\s*\($/, '');
    return { reason: BLOCK_CSS_SCRIPT_FUNCTIONS.includes(name) ? 'script' : 'resource', construct: `${name}(` };
  }
  const property = PROPERTY_PATTERN.exec(skeleton);
  if (property) return { reason: 'script', construct: property[0].replace(/^[;{\s]*/, '').replace(/\s*:$/, '') };
  if (BLOCK_CSS_FIXED_POSITION_PATTERN.test(skeleton)) return { reason: 'overlay', construct: 'position: fixed' };
  for (const match of skeleton.matchAll(AT_RULE_PATTERN)) {
    if (!BLOCK_CSS_ALLOWED_AT_RULES.has(match[1]!)) return { reason: 'at-rule', construct: `@${match[1]!}` };
  }
  return null;
}

/**
 * The `<style>` body for a block's custom CSS and the hash its wrapper carries as
 * `data-pb-css`, or `null` when there is nothing to render or the stored text
 * fails the render check (FR-006: the block then renders without it).
 */
export function scopeBlockCss(text: string | null | undefined): { hash: string; css: string } | null {
  if (typeof text !== 'string' || text.trim() === '') return null;
  if (blockCssLexicalProblem(text) !== null) return null;
  const hash = blockCssHash(text);
  return { hash, css: `@scope ([${BLOCK_CSS_ATTRIBUTE}="${hash}"]) { :scope { ${text} } }` };
}
