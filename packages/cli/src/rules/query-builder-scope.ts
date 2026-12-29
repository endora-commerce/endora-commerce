/**
 * `check:query-builder-scope` — a query builder over a tenant-scoped entity
 * applies the entity filters, or says why it does not.
 *
 * `em.find*` narrows a read to the caller's organizations through the entity's
 * global filter. `em.createQueryBuilder(Entity)` does not: MikroORM applies the
 * filters to a query builder only when `await qb.applyFilters()` is called. The
 * two read alike, so the call is easy to leave out.
 *
 * **What it refuses.** `createQueryBuilder(Entity)` (or `em.qb(Entity)`) on an
 * entity that carries a tenant filter (`@OrgScoped`, `@CustomerScoped`)
 * unless
 *
 *   * the same function awaits `applyFilters()` on it before it runs, or
 *   * the statement is preceded by `// unfiltered-query-builder: <what the
 *     statement is for>`.
 *
 * An entity whose class is not among the files read is judged as a scoped one: a
 * package's import says nothing about the class behind it. A reason above a
 * builder that needs none is reported too, so none outlives its statement.
 *
 * **What it does not see.** A builder handed to another function to run needs a
 * reason, because the call cannot be followed there. SQL text is outside it: no
 * filter ever looks as if it applied there.
 */
import ts from 'typescript';

export const PREFIX = '[query-builder-scope]';

/** The comment that says what an unfiltered builder is for. */
export const REASON_TOKEN = 'unfiltered-query-builder';

/** A cheap pre-filter: only a file that spells one of these can hold a site. */
export const QUERY_BUILDER_HINT = /\bcreateQueryBuilder\b|\.\s*qb\s*(?:<[^>]*>)?\(|unfiltered-query-builder/;

/** The classifications that put a filter on the entity. */
const FILTERED: ReadonlySet<string> = new Set(['OrgScoped', 'CustomerScoped']);

/** What runs a builder's statement. */
const RUNS = /^(?:execute|stream|then|get[A-Z]\w*)$/;

export type QueryBuilderFindingKind = 'unfiltered' | 'empty-reason' | 'reason-without-need';

export interface QueryBuilderFinding {
  readonly file: string;
  readonly line: number;
  readonly kind: QueryBuilderFindingKind;
  /** The entity as written, or `''` for a reason with no builder under it. */
  readonly entity: string;
}

export interface QueryBuilderScopeInput {
  /** The files to judge: path -> text. */
  readonly sources: ReadonlyMap<string, string>;
  /** Every classified entity: class name -> the decorators its declarations carry. */
  readonly classifications: ReadonlyMap<string, readonly string[]>;
}

export interface QueryBuilderScopeResult {
  /** Every query builder over an entity, scoped or not. */
  readonly sites: number;
  readonly findings: readonly QueryBuilderFinding[];
}

/** Class name -> decorators, over the findings of `entity-tenant-classification`'s readers. */
export function classificationsOf(
  entities: Iterable<{ readonly className: string; readonly classifications: readonly string[] }>,
): Map<string, readonly string[]> {
  const byName = new Map<string, readonly string[]>();
  for (const { className, classifications } of entities) {
    // Two modules may name a class alike; the name is then scoped if either is.
    byName.set(className, [...(byName.get(className) ?? []), ...classifications]);
  }
  return byName;
}

function builderCall(node: ts.Node): ts.CallExpression | null {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null;
  const name = node.expression.name.text;
  if (name !== 'createQueryBuilder' && name !== 'qb') return null;
  return node.arguments.length > 0 ? node : null;
}

const isFunction = (node: ts.Node): boolean => ts.isFunctionLike(node) || ts.isSourceFile(node);

/** The top of the `builder.where(…).limit(…)` chain, and the methods called along it. */
function chainOf(builder: ts.CallExpression): { readonly top: ts.Expression; readonly methods: readonly ts.CallExpression[] } {
  const methods: ts.CallExpression[] = [];
  let top: ts.Expression = builder;
  for (;;) {
    const access: ts.Node = top.parent;
    if (!ts.isPropertyAccessExpression(access) || access.expression !== top) return { top, methods };
    if (!ts.isCallExpression(access.parent) || access.parent.expression !== access) return { top, methods };
    top = access.parent;
    methods.push(access.parent);
  }
}

const methodOf = (call: ts.CallExpression): string =>
  ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : '';

/** `true` when the function awaits `applyFilters()` on the builder before the first call that runs it. */
function filtersApplied(builder: ts.CallExpression): boolean {
  const { top, methods } = chainOf(builder);
  if (methods.some((call) => RUNS.test(methodOf(call)))) return false;
  if (methods.some((call) => methodOf(call) === 'applyFilters')) return ts.isAwaitExpression(top.parent);
  const declaration = top.parent;
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return false;
  const name = declaration.name.text;

  let scope: ts.Node = declaration;
  while (!isFunction(scope)) scope = scope.parent;
  let applied = Infinity;
  let run = Infinity;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) {
      const called = ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : null;
      if (node.name.text === 'applyFilters' && called !== null && ts.isAwaitExpression(called.parent)) {
        applied = Math.min(applied, node.getStart());
      } else if (RUNS.test(node.name.text)) {
        run = Math.min(run, node.getStart());
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return applied < run;
}

/** The statement (or class member) a reason is written above. */
function statementOf(node: ts.Node): ts.Node {
  let at = node;
  while (!ts.isStatement(at) && !ts.isClassElement(at) && !ts.isSourceFile(at.parent)) at = at.parent;
  return at;
}

interface Reason {
  readonly position: number;
  readonly text: string;
}

function reasonsIn(source: ts.SourceFile): Map<number, Reason> {
  const reasons = new Map<number, Reason>();
  const seen = new Set<number>();
  const visit = (node: ts.Node): void => {
    for (const range of ts.getLeadingCommentRanges(source.text, node.getFullStart()) ?? []) {
      if (seen.has(range.pos)) continue;
      seen.add(range.pos);
      const found = new RegExp(`^(?://|/\\*+)[\\s*]*${REASON_TOKEN}\\b:?([^\\n]*)`).exec(source.text.slice(range.pos, range.end));
      if (found !== null) {
        reasons.set(range.pos, { position: range.pos, text: (found[1] ?? '').replace(/\*\/\s*$/, '').trim() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reasons;
}

/** The analysis over source text. */
export function checkQueryBuilderScope(input: QueryBuilderScopeInput): QueryBuilderScopeResult {
  let sites = 0;
  const findings: QueryBuilderFinding[] = [];
  for (const [file, text] of input.sources) {
    if (!QUERY_BUILDER_HINT.test(text)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const report = (kind: QueryBuilderFindingKind, position: number, entity: string): void => {
      findings.push({ file, line: source.getLineAndCharacterOfPosition(position).line + 1, kind, entity });
    };
    const reasons = reasonsIn(source);
    const used = new Set<number>();
    const visit = (node: ts.Node): void => {
      const builder = builderCall(node);
      if (builder !== null) {
        sites += 1;
        const entity = builder.arguments[0]!.getText();
        const known = input.classifications.get(entity);
        const scoped = known === undefined || known.length === 0 || known.some((name) => FILTERED.has(name));
        if (scoped && !filtersApplied(builder)) {
          const above = (ts.getLeadingCommentRanges(text, statementOf(builder).getFullStart()) ?? [])
            .map((range) => reasons.get(range.pos))
            .find((reason) => reason !== undefined);
          if (above !== undefined) used.add(above.position);
          if (above === undefined) report('unfiltered', builder.getStart(), entity);
          else if (above.text === '') report('empty-reason', builder.getStart(), entity);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    for (const reason of reasons.values()) {
      if (!used.has(reason.position)) report('reason-without-need', reason.position, '');
    }
  }
  return { sites, findings };
}

/** The finding as both hosts print it. */
export function describeQueryBuilderFinding(found: QueryBuilderFinding): string {
  switch (found.kind) {
    case 'unfiltered':
      return (
        `a query builder over \`${found.entity}\` takes no entity filter by itself. Call \`await qb.applyFilters()\` ` +
        `before it runs, or write \`// ${REASON_TOKEN}: <what the statement is for>\` above the statement.`
      );
    case 'empty-reason':
      return `\`${REASON_TOKEN}\` above the query builder over \`${found.entity}\` says nothing. Write what the statement is for.`;
    case 'reason-without-need':
      return `\`${REASON_TOKEN}\` stands above no query builder that needs it. Remove the comment.`;
  }
}

/** Ledger identity of a finding over a package: the file, the kind and the entity, not the line. */
export const keyOf = (found: QueryBuilderFinding): string => `${found.file}|${found.kind}|${found.entity}`;
