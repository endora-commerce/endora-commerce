/**
 * A module manifest's `policyContributions`, read without running the
 * manifest (`specs/188-policy-points/` FR-016, `contracts/admin-and-introspection.md`
 * §3) — the way `command-middleware-declarations.ts` reads `commandMiddleware`.
 *
 * A contribution the analysis cannot read as literals is returned as
 * `unresolved`, never skipped: "no participant" is the direction that agrees
 * with the defect.
 */
import ts from 'typescript';

export interface StaticPolicyContribution {
  readonly point: string;
  readonly id: string;
  readonly overrides: boolean;
  readonly line: number;
}

export interface StaticPolicyContributionReading {
  readonly declarations: readonly StaticPolicyContribution[];
  readonly unresolved: readonly { readonly line: number; readonly text: string }[];
}

const TEXT_LIMIT = 120;

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

function nameOf(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  return null;
}

function stringOf(node: ts.Expression | undefined): string | null {
  if (node === undefined) return null;
  const value = unwrap(node);
  return ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value) ? value.text : null;
}

/** The `policyContributions` of the manifest written in `source`. */
export function policyContributionDeclarationsIn(source: string, file: string): StaticPolicyContributionReading {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const textOf = (node: ts.Node): string => {
    const text = node.getText(sf).replace(/\s+/g, ' ');
    return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1)}…` : text;
  };
  const declarations: StaticPolicyContribution[] = [];
  const unresolved: { line: number; text: string }[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && nameOf(node.name) === 'policyContributions') {
      const list = unwrap(node.initializer);
      if (!ts.isArrayLiteralExpression(list)) {
        unresolved.push({ line: lineOf(node), text: textOf(node) });
        return;
      }
      for (const element of list.elements) {
        const value = unwrap(element as ts.Expression);
        let point: string | null = null;
        let id: string | null = null;
        let overrides: boolean | null = false;
        if (ts.isObjectLiteralExpression(value)) {
          for (const property of value.properties) {
            if (!ts.isPropertyAssignment(property)) continue;
            const name = nameOf(property.name);
            if (name === 'point') point = stringOf(property.initializer);
            if (name === 'id') id = stringOf(property.initializer);
            if (name === 'overrides') {
              const flag = unwrap(property.initializer);
              overrides =
                flag.kind === ts.SyntaxKind.TrueKeyword ? true : flag.kind === ts.SyntaxKind.FalseKeyword ? false : null;
            }
          }
        }
        if (point === null || id === null || overrides === null) {
          unresolved.push({ line: lineOf(element), text: textOf(element) });
          continue;
        }
        declarations.push({ point, id, overrides, line: lineOf(element) });
      }
      return;
    }
    node.forEachChild(visit);
  };
  sf.forEachChild(visit);
  return { declarations, unresolved };
}
