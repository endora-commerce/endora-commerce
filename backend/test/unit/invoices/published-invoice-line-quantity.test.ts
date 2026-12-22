import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { contractSource } from '../../helpers/published-port-source.js';

/**
 * Issues #1364 and #2754 — the rule an outside reader of invoice lines needs,
 * in the published contract. A proforma carries a complaint refunded before it
 * as a price reduction: a line stored with quantity 0 and a negative value at
 * the goods' rate, as corrections have since #885. A VAT invoice never does:
 * such a complaint is corrected by a corrective invoice issued straight after
 * the first invoice (#2754). The rule is stated in terms every published line
 * carries — quantity 0 and a non-zero `netValue` — and the value is read from
 * `netValue` / `grossValue`. Since #2663 the line also publishes its
 * `orderItemId` and `lineKind`, which name the goods line a reduction reduces.
 *
 * A JSDoc ships in the published `.d.ts` and nowhere else a consumer looks, so
 * the sentence is read straight out of `packages/contracts/src`.
 */
function propertyDocBlock(file: string, constName: string, property: string): string {
  const text = contractSource(file);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === constName) {
      const inner = (n: ts.Node): void => {
        if (found) return;
        if (ts.isPropertyAssignment(n) && n.name.getText(sf) === property) found = n;
        else ts.forEachChild(n, inner);
      };
      inner(node);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!found) return '';
  const ranges = ts.getLeadingCommentRanges(text, found.pos) ?? [];
  return ranges
    .map((range) => text.slice(range.pos, range.end))
    .join('\n')
    .replace(/^\s*\/?\*+\/?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function memberDocBlock(file: string, interfaceName: string, member: string): string {
  const text = contractSource(file);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const declaration = sf.statements.find(
    (s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === interfaceName,
  );
  const node = declaration?.members.find((m) => m.name?.getText(sf) === member);
  if (!node) return '';
  return (ts.getLeadingCommentRanges(text, node.pos) ?? [])
    .map((range) => text.slice(range.pos, range.end))
    .join('\n')
    .replace(/^\s*\/?\*+\/?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('the published invoice line quantity rule (#1364, #2754)', () => {
  const doc = propertyDocBlock('invoices.ts', 'invoiceLineSchema', 'quantity');

  it('states the rule on a correction and a proforma, in published terms only', () => {
    expect(doc).toContain(
      'On a correction or a proforma, a line with quantity 0 and a non-zero `netValue` is a price reduction',
    );
  });

  it('states what it is on a proforma', () => {
    expect(doc).toMatch(/On a proforma it is negative and taxed at the goods' rate/);
    expect(doc).toContain('#1364');
  });

  it('says a VAT invoice never carries one, and how such a complaint is documented instead', () => {
    expect(doc).toMatch(/A VAT invoice never carries one/);
    expect(doc).toMatch(/corrective invoice issued straight after it/);
    expect(doc).toContain('#2754');
  });

  it('says where its value is read from', () => {
    expect(doc).toMatch(/Read its value from `netValue` \/ `grossValue`; `unitNetPrice` is informational/);
  });

  it('no longer says an invoice carries one', () => {
    expect(doc).not.toMatch(/On an invoice or proforma/);
    expect(doc).not.toMatch(/On any document/);
  });
});

describe('the published line identity (#2663)', () => {
  const orderItemDoc = propertyDocBlock('invoices.ts', 'invoiceLineSchema', 'orderItemId');
  const lineKindDoc = propertyDocBlock('invoices.ts', 'invoiceLineSchema', 'lineKind');

  it('says a price reduction names, through orderItemId, the goods line it reduces', () => {
    expect(orderItemDoc).toMatch(/`price_reduction` line names, through `orderItemId`, the goods line it reduces/);
    expect(orderItemDoc).toContain('#2663');
  });

  it('says when orderItemId is null', () => {
    expect(orderItemDoc).toMatch(/`null`/);
  });

  it('says what a null or absent lineKind means', () => {
    expect(lineKindDoc).toMatch(/`null`/);
    expect(lineKindDoc).toMatch(/issued before/);
  });
});

describe('the published complaint money read (#1364)', () => {
  const doc = memberDocBlock('returns.ts', 'ReturnRefundReadPort', 'listPriceReductions');

  it('states the set it counts and the amount it reads', () => {
    expect(doc).toMatch(/settled with a refund or a credit/);
    expect(doc).toMatch(/whether or not the money has been paid out/);
    expect(doc).toMatch(/approved amount/);
    expect(doc).toMatch(/no discount/i);
  });
});
