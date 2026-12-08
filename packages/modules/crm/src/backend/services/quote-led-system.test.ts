import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as contracts from '@endora-commerce/contracts';
import type { OpportunityCommandPort } from '@endora-commerce/contracts';
import { isQuoteLedSystem, quoteLedSystem, type QuoteLedSystem } from './quote-led-system.js';

const here = dirname(fileURLToPath(import.meta.url));
const crmRoot = join(here, '..', '..', '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

/** Whether a JSON-shaped value (what a route body or a port input parses into) can be the capability. */
type CanCarry<T> = QuoteLedSystem extends T ? true : false;

/**
 * `specs/203-quote-led-crm/` T036 (research R-10) — the quote-led exemption is keyed on a
 * module-private value no request, port input or event can carry.
 */
describe('quoteLedSystem — CRM’s private capability', () => {
  it('is recognised only as itself: a look-alike symbol is not it', () => {
    expect(isQuoteLedSystem(quoteLedSystem)).toBe(true);
    expect(isQuoteLedSystem(Symbol('CRM quoteLedSystem capability'))).toBe(false);
    expect(isQuoteLedSystem(Symbol.for('CRM quoteLedSystem capability'))).toBe(false);
    expect(isQuoteLedSystem('quoteLedSystem')).toBe(false);
    expect(isQuoteLedSystem(undefined)).toBe(false);
  });

  it('cannot be serialised: a body, a job or an event loses it', () => {
    expect(JSON.stringify({ system: quoteLedSystem })).toBe('{}');
    expect(JSON.parse(JSON.stringify([quoteLedSystem]))).toEqual([null]);
  });

  it('is not assignable to anything a JSON body or a port input parses into (type level)', () => {
    expectTypeOf<CanCarry<string | number | boolean | null>>().toEqualTypeOf<false>();
    expectTypeOf<CanCarry<Record<string, string | number | boolean | null>>>().toEqualTypeOf<false>();
    // No port method takes it: the command port's inputs are the contracts' Zod-inferred shapes.
    expectTypeOf<CanCarry<Parameters<OpportunityCommandPort['create']>[0]>>().toEqualTypeOf<false>();
    expectTypeOf<CanCarry<Parameters<OpportunityCommandPort['transition']>[1]>>().toEqualTypeOf<false>();
    expectTypeOf<CanCarry<Parameters<OpportunityCommandPort['applyQuoteTrigger']>[1]>>().toEqualTypeOf<false>();
  });

  it('no contracts export, route file or package entry point names it', () => {
    expect(Object.keys(contracts).filter((name) => /quoteLedSystem/i.test(name))).toEqual([]);
    const routes = sources(join(crmRoot, 'src', 'backend', 'routes'));
    expect(routes.length).toBeGreaterThan(0);
    for (const file of routes) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/quote-led-system|quoteLedSystem/);
    }
    const contractsSources = sources(join(crmRoot, '..', '..', 'contracts', 'src'));
    for (const file of contractsSources) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/quoteLedSystem/);
    }
    const manifest = JSON.parse(readFileSync(join(crmRoot, 'package.json'), 'utf8')) as { exports: Record<string, unknown> };
    expect(JSON.stringify(manifest.exports)).not.toMatch(/quote-led-system/);
    // The package's backend entry re-exports nothing from it.
    expect(readFileSync(join(crmRoot, 'src', 'backend', 'index.ts'), 'utf8')).not.toMatch(
      /export\s*\{[^}]*quoteLedSystem|export \* from '\.\/services\/quote-led-system/,
    );
  });
});
