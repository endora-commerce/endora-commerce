import { describe, expect, it } from 'vitest';
import { canonicalRoleName, mergeRoleNameKey } from './organization-role-name.js';

/**
 * Issue #2733 — the canonical form organization role names are compared in.
 *
 * This table **pins** what `canonicalRoleName` answers. Migration
 * `20261228T165759_organizations_role_name_canonical` stored these answers in
 * `organization_roles.name_normalized` for every custom role that existed when
 * it ran, so a change that turns any row here red changes what the migration
 * computed: it needs a new backfill migration of its own, not an edited
 * expectation.
 */
const PINNED: ReadonlyArray<readonly [label: string, input: string, canonical: string]> = [
  ['plain ASCII', 'Buyers', 'buyers'],
  ['already canonical', 'sales team', 'sales team'],
  ['surrounding spaces', '  Buyers  ', 'buyers'],
  ['several spaces between words', 'Sales    Team', 'sales team'],
  ['tab and new line', '\tSales\t\nTeam\r\n', 'sales team'],
  ['no-break space', 'Sales\u00A0Team', 'sales team'],
  ['ideographic space', 'Sales\u3000Team', 'sales team'],
  ['em space and thin space', 'Sales\u2003\u2009Team', 'sales team'],
  ['full-width Latin letters', '\uFF22\uFF55\uFF59\uFF45\uFF52\uFF53', 'buyers'],
  ['full-width mixed with ASCII', '\uFF22uyers', 'buyers'],
  ['ligature fi', '\uFB01nance', 'finance'],
  ['ligature ffl', 'Ra\uFB04e', 'raffle'],
  ['roman numeral twelve', 'Team \u216B', 'team xii'],
  ['circled digit', 'Team \u2460', 'team 1'],
  ['superscript two', 'Level\u00B2', 'level2'],
  ['ohm sign', '\u2126mega', '\u03C9mega'],
  ['composed é', 'Caf\u00E9', 'caf\u00E9'],
  ['decomposed é composes', 'Cafe\u0301', 'caf\u00E9'],
  ['zero-width space inside', 'Buy\u200Bers', 'buyers'],
  ['zero-width joiner and non-joiner', 'Bu\u200Dy\u200Cers', 'buyers'],
  ['soft hyphen', 'Buy\u00ADers', 'buyers'],
  ['word joiner', 'Buy\u2060ers', 'buyers'],
  ['byte order mark at the start', '\uFEFFBuyers', 'buyers'],
  ['left-to-right and right-to-left marks', '\u200EBuyers\u200F', 'buyers'],
  ['bidi embedding and isolate', '\u202ABuyers\u202C\u2066x\u2069', 'buyersx'],
  ['invisible characters between spaces', 'Sales \u200B Team', 'sales team'],
  ['only invisible characters', '\u200B\u2060\uFEFF', ''],
  ['only whitespace', ' \u3000\t', ''],
  ['German sharp s stays', 'Stra\u00DFe', 'stra\u00DFe'],
  ['double s stays', 'STRASSE', 'strasse'],
  ['capital sharp s', '\u1E9E', '\u00DF'],
  ['Turkish dotted capital I', '\u0130stanbul', 'i\u0307stanbul'],
  ['Turkish dotless small i', '\u0131', '\u0131'],
  ['plain capital I', 'ISTANBUL', 'istanbul'],
  ['Polish letters', 'CZ\u0141ONEK', 'cz\u0142onek'],
  ['Greek capital sigma', '\u03A3\u039F\u03A6\u0399\u0391', '\u03C3\u03BF\u03C6\u03B9\u03B1'],
  ['Cyrillic look-alike stays Cyrillic', '\u0410dministrator', '\u0430dministrator'],
  ['emoji with variation selector kept', 'Team \u2B50\uFE0F', 'team \u2B50\uFE0F'],
];

describe('canonicalRoleName (issue #2733)', () => {
  it.each(PINNED)('%s', (_label, input, canonical) => {
    expect(canonicalRoleName(input)).toBe(canonical);
  });

  it('is idempotent on every pinned case', () => {
    for (const [, input] of PINNED) {
      const once = canonicalRoleName(input);
      expect(canonicalRoleName(once)).toBe(once);
    }
  });

  it('does not make ß and ss one name', () => {
    expect(canonicalRoleName('Stra\u00DFe')).not.toBe(canonicalRoleName('Strasse'));
  });

  it('does not make a Cyrillic look-alike the Latin name', () => {
    expect(canonicalRoleName('\u0410dministrator')).not.toBe(canonicalRoleName('Administrator'));
  });
});

describe('mergeRoleNameKey — what an Organization merge matches roles by', () => {
  it('trims and lower-cases, and nothing more', () => {
    expect(mergeRoleNameKey('  Buyers ')).toBe('buyers');
    expect(mergeRoleNameKey('Sales  Team')).toBe('sales  team');
    expect(mergeRoleNameKey('\uFF22uyers')).toBe('\uFF42uyers');
    expect(mergeRoleNameKey('Buy\u200Bers')).toBe('buy\u200Bers');
  });
});
