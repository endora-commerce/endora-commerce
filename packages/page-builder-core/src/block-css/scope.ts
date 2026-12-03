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

/** Functions that load a resource, or (`expression`) run script in legacy engines. */
export const BLOCK_CSS_RESOURCE_FUNCTIONS: readonly string[] = ['url', 'image-set', '-webkit-image-set', 'src'];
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

/** Whether `text` may be rendered: the lexical half of the save-time rules. */
function renderable(text: string): boolean {
  if (text.length > BLOCK_CSS_MAX_LENGTH) return false;
  if (text.includes('<') || text.includes('\\')) return false;
  const skeleton = lexicalSkeleton(text);
  if (skeleton === null) return false;
  if (FUNCTION_PATTERN.test(skeleton) || PROPERTY_PATTERN.test(skeleton)) return false;
  for (const match of skeleton.matchAll(AT_RULE_PATTERN)) {
    if (!BLOCK_CSS_ALLOWED_AT_RULES.has(match[1]!)) return false;
  }
  return true;
}

/**
 * The `<style>` body for a block's custom CSS and the hash its wrapper carries as
 * `data-pb-css`, or `null` when there is nothing to render or the stored text
 * fails the render check (FR-006: the block then renders without it).
 */
export function scopeBlockCss(text: string | null | undefined): { hash: string; css: string } | null {
  if (typeof text !== 'string' || text.trim() === '') return null;
  if (!renderable(text)) return null;
  const hash = blockCssHash(text);
  return { hash, css: `@scope ([${BLOCK_CSS_ATTRIBUTE}="${hash}"]) { :scope { ${text} } }` };
}
