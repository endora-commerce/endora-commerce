import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `specs/202-product-visibility-rules/` FR-090, FR-091 (contracts/ports.md §6) — who may set
 * `admitRuleExcluded`.
 *
 * The flag is an optional field of published contracts (`ProductAvailabilityScope`,
 * `CartWritePort.addItems` options, `CreateForCustomerOptions`), so the type system lets any
 * in-process module set it, and `cartReadPort` forwards `addItems` options verbatim. It must not
 * spread: a module that sets it admits a product the website rule keeps off the channel. The rule
 * is held here, by the module sources that **name** it:
 *
 * - the implementations that read it (`catalog`'s availability, `carts`' add and view,
 *   `quote_requests`' create, `orders`' placement);
 * - the setters the plan names: `orders`' admin order create, admin preview and operator clone to
 *   a quote request.
 *
 * A new file naming the flag fails until it is reviewed and listed; a listed file that stops naming
 * it fails too, so the list never outlives the code. Test files are not scanned.
 */
const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');
const MODULES = join(REPO_ROOT, 'packages', 'modules');

const ALLOWED: Readonly<Record<string, string>> = {
  // Implementations — read the flag, never set it for another caller.
  'catalog/src/backend/services/product-availability.service.ts': 'answers the flag (second pass)',
  'catalog/src/backend/services/product-availability.sql.ts': 'the condition the second pass judges by',
  'catalog/src/backend/index.ts': 'wires the rule-excluded source',
  'catalog/src/manifest.ts': 'the degradation text of productRuleGovernancePort',
  'carts/src/backend/services/cart-service.ts': 'addItems threads the caller’s flag to its availability read',
  'carts/src/backend/services/cart-availability.ts': 'lines bound to the basket’s source quote (FR-090, D21)',
  'quote_requests/src/backend/services/rfq-service.ts': 'createForCustomer honours the explicit option',
  'orders/src/backend/services/placement-minimums.ts': 'placement keeps the vouched quote’s lines',
  'orders/src/backend/services/order-service.ts': 'placement’s internal option; never on OrderPlaceOptions',
  // Setters (FR-091, Q3).
  'orders/src/backend/services/order-creation-admin-service.ts': 'admin order create',
  'orders/src/backend/routes.ts': 'admin order preview',
  'orders/src/backend/services/order-clone-to-quote-service.ts': 'operator clone to a quote request',
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

function namingTheFlag(): string[] {
  const found: string[] = [];
  for (const module of readdirSync(MODULES)) {
    const src = join(MODULES, module, 'src');
    try {
      if (!statSync(src).isDirectory()) continue;
    } catch {
      continue;
    }
    for (const file of sourceFiles(src)) {
      if (readFileSync(file, 'utf8').includes('admitRuleExcluded')) {
        found.push(relative(MODULES, file).split(sep).join('/'));
      }
    }
  }
  return found.sort();
}

describe('admitRuleExcluded is named only by its implementations and its intended setters (spec 202)', () => {
  const found = namingTheFlag();

  it('no other module source names the flag', () => {
    expect(found.filter((file) => !(file in ALLOWED))).toEqual([]);
  });

  it('every listed file still names it (the list does not outlive the code)', () => {
    expect(Object.keys(ALLOWED).filter((file) => !found.includes(file)).sort()).toEqual([]);
  });
});
