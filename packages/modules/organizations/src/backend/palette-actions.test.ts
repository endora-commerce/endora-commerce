import { describe, expect, it } from 'vitest';
import { manifest } from '../manifest.js';

/**
 * Issue #3603 — the palette entry for `/organizations` is offered to every
 * code that opens the screen. The route gate is
 * `requireAdminAny(['customers:read', 'customers:manage'])`, so a role holding
 * only `customers:manage` finds the entry too.
 */
describe('organizations palette action open-organizations', () => {
  it('names both codes that open /organizations', () => {
    const action = manifest.actions?.find((candidate) => candidate.id === 'open-organizations');
    expect(action?.targetRoute).toBe('/organizations');
    expect(action?.requiredPermission).toEqual(['customers:read', 'customers:manage']);
  });
});
