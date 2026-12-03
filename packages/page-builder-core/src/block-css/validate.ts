/**
 * Per-block custom CSS — the save half (`specs/195-page-builder-styling-gaps/`
 * FR-005, research R-03 / R-05, contracts/block-custom-css.md §3 and §6).
 *
 * A real parse (postcss), so the editor gets a syntax error with its line and
 * column, and the structural rules are a tree walk rather than a pattern. It is
 * reachable only through the backend-only `@endora-commerce/page-builder-core/block-css`
 * subpath; the main barrel never re-exports it, so postcss reaches no browser
 * bundle (`barrel.test.ts` holds that line).
 *
 * The rules are the render lexer's (`./scope.ts`) plus what only a parse can
 * see. The text is parsed as the body of `:scope{ … }`, which is how the render
 * uses it, so a `}` that would close the block's rule early shows up as a second
 * root node.
 */

import postcss, { CssSyntaxError, type ChildNode } from 'postcss';
import {
  blockCssLexicalProblem,
  BLOCK_CSS_ALLOWED_AT_RULES,
  BLOCK_CSS_FIXED_POSITION_PATTERN,
  BLOCK_CSS_MAX_LENGTH,
  BLOCK_CSS_RESOURCE_FUNCTIONS,
  BLOCK_CSS_SCRIPT_FUNCTIONS,
  BLOCK_CSS_SCRIPT_PROPERTIES,
} from './scope.js';

export type BlockCssRefusalReason = 'syntax' | 'scope-escape' | 'at-rule' | 'resource' | 'script' | 'overlay' | 'character' | 'length';

export interface BlockCssRefusal {
  reason: BlockCssRefusalReason;
  /** What was refused, as written: `@import`, `url(`, `<`, the parser's message. */
  construct: string;
  /** 1-based, in the text the editor wrote. */
  line?: number;
  column?: number;
}

/** What precedes the editor's text in the parsed source; columns on line 1 are shifted back by it. */
const WRAPPER_OPEN = ':scope{';

function functionPattern(names: readonly string[]): RegExp {
  return new RegExp(`(?:^|[^a-z0-9_-])(${names.map((name) => name.replace(/[-]/g, '\\-')).join('|')})\\s*\\(`, 'i');
}

const RESOURCE_PATTERN = functionPattern(BLOCK_CSS_RESOURCE_FUNCTIONS);
const SCRIPT_PATTERN = functionPattern(BLOCK_CSS_SCRIPT_FUNCTIONS);
const SCRIPT_PROPERTIES = new Set(BLOCK_CSS_SCRIPT_PROPERTIES);

function position(line: number | undefined, column: number | undefined): { line?: number; column?: number } {
  if (line === undefined || column === undefined) return {};
  return { line, column: line === 1 ? Math.max(1, column - WRAPPER_OPEN.length) : column };
}

function nodePosition(node: ChildNode): { line?: number; column?: number } {
  return position(node.source?.start?.line, node.source?.start?.column);
}

/** The line and column of the first `index` characters of `text`, 1-based. */
function offsetPosition(text: string, index: number): { line: number; column: number } {
  const before = text.slice(0, index);
  const line = before.split('\n').length;
  const column = index - before.lastIndexOf('\n');
  return { line, column };
}

function refuseFunction(value: string, node: ChildNode): BlockCssRefusal | null {
  const resource = RESOURCE_PATTERN.exec(value);
  if (resource) return { reason: 'resource', construct: `${resource[1]!.toLowerCase()}(`, ...nodePosition(node) };
  const script = SCRIPT_PATTERN.exec(value);
  if (script) return { reason: 'script', construct: `${script[1]!.toLowerCase()}(`, ...nodePosition(node) };
  return null;
}

function refuseNode(node: ChildNode): BlockCssRefusal | null {
  if (node.type === 'atrule') {
    const name = node.name.toLowerCase();
    if (!BLOCK_CSS_ALLOWED_AT_RULES.has(name)) return { reason: 'at-rule', construct: `@${name}`, ...nodePosition(node) };
    return refuseFunction(node.params, node);
  }
  if (node.type === 'decl') {
    const property = node.prop.toLowerCase();
    if (SCRIPT_PROPERTIES.has(property)) return { reason: 'script', construct: property, ...nodePosition(node) };
    // Review of #2176: a fixed box leaves the block and can cover the whole window.
    if (BLOCK_CSS_FIXED_POSITION_PATTERN.test(`${property}:${node.value.toLowerCase()}`)) {
      return { reason: 'overlay', construct: 'position: fixed', ...nodePosition(node) };
    }
    return refuseFunction(node.value, node);
  }
  return null;
}

/** The first rule `text` breaks, or `null` when it may be stored. */
export function validateBlockCss(text: string): BlockCssRefusal | null {
  if (text.length > BLOCK_CSS_MAX_LENGTH) return { reason: 'length', construct: String(BLOCK_CSS_MAX_LENGTH) };
  const character = text.search(/[<\\]/);
  if (character !== -1) return { reason: 'character', construct: text[character]!, ...offsetPosition(text, character) };

  let root: postcss.Root;
  try {
    root = postcss.parse(`${WRAPPER_OPEN}${text}\n}`);
  } catch (error) {
    if (error instanceof CssSyntaxError) return { reason: 'syntax', construct: error.reason, ...position(error.line, error.column) };
    throw error;
  }

  const [wrapper, escaped] = root.nodes;
  if (escaped) return { reason: 'scope-escape', construct: '}', ...nodePosition(escaped) };
  if (!wrapper || wrapper.type !== 'rule') return null;

  let refusal: BlockCssRefusal | null = null;
  wrapper.walk((node) => {
    refusal = refuseNode(node);
    return refusal === null ? undefined : false;
  });
  if (refusal) return refusal;
  // What parses can still be what the render drops (a newline inside a string, a
  // brace inside a custom property's value): never store that (review of #2176).
  const lexical = blockCssLexicalProblem(text);
  return lexical ? { reason: lexical.reason, construct: lexical.construct } : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function findInNode(node: unknown): (BlockCssRefusal & { blockType: string }) | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findInNode(item);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(node)) return null;
  const props = node['props'];
  if (typeof node['type'] === 'string' && isRecord(props) && typeof props['customCss'] === 'string' && props['customCss'].trim() !== '') {
    const refusal = validateBlockCss(props['customCss']);
    if (refusal) return { blockType: node['type'], ...refusal };
  }
  for (const value of Object.values(node)) {
    if (typeof value === 'object' && value !== null) {
      const found = findInNode(value);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The first refused custom CSS in a content envelope's language trees — `content`,
 * `zones`, slots and array-item slots at any depth — with the type of the block
 * that carries it, or `null`. Each module turns it into its own 422 (the library
 * cannot depend on the platform's `HttpError`).
 */
export function findBlockCssRefusalInTrees(languages: Record<string, unknown>): (BlockCssRefusal & { blockType: string }) | null {
  for (const tree of Object.values(languages)) {
    const found = findInNode(tree);
    if (found) return found;
  }
  return null;
}
