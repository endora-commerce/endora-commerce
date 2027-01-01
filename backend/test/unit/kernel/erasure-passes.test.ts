import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';

/**
 * Issue #3915, Constitution XVII — a module registers an erasure pass exactly
 * when its manifest declares `keepsPersonalDataWhileOff`. The composition
 * refuses a pass without the declaration (`ErasurePassCompositionError`); this
 * file holds the other direction, which the composition cannot refuse without
 * stopping the boot of a deployment whose own module declares it already.
 */
const MODULES = fileURLToPath(new URL('../../../../packages/modules/', import.meta.url));

/** Declared, and not moved to `ctx.erasurePass` yet. Only ever gets shorter. */
const WAITING = [
  'analytics',
  'comparisons',
  'crm',
  'customer_notifications',
  'inventory',
  'mfa',
  'newsletter',
  'product_reviews',
  'pwa',
  'quote_requests',
  'returns',
  'shopping_lists',
];

function registersPass(moduleId: string): boolean {
  const root = join(MODULES, moduleId, 'src', 'backend');
  if (!existsSync(root)) return false;
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .some((file) => readFileSync(join(root, file), 'utf8').includes('ctx.erasurePass('));
}

const declared = REGISTERED_MANIFESTS.map((entry) => entry.manifest)
  .filter(({ activation }) => activation !== undefined && 'keepsPersonalDataWhileOff' in activation && activation.keepsPersonalDataWhileOff)
  .map((manifest) => manifest.id)
  .sort();

describe('erasure passes and their declaration (#3915)', () => {
  it('every module that keeps personal data while off registers a pass, but the ones still waiting', () => {
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.filter((id) => !registersPass(id))).toEqual(WAITING);
  });

  it('no module registers a pass without the declaration', () => {
    const registering = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id).filter(registersPass);
    expect(registering).toContain('forms');
    expect(registering.filter((id) => !declared.includes(id))).toEqual([]);
  });
});
